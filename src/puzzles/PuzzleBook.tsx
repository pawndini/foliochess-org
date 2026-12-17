// Puzzle book mode: the book's diagrams as exercises, solved move by move on the board against the book's own
// solutions (src/puzzles/solutions.ts), with the book answering for the other side.
//
// Progress is saved per book (src/storage/db.ts): solved on your own, due for review (a wrong move, a hint or the
// solution shown in the latest attempt), and the puzzle last open.
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Chess, type Square } from 'chess.js'
import { Chessboard, type PieceDropHandlerArgs } from 'react-chessboard'
import { groupPuzzles, matchesQuery, type Puzzle } from './book'
import { hint, nextMove, numberedLine, playReply, positionAt, retry, reveal, solverSide, startAttempt, tryMove, turnOf, unplayable, type Attempt } from './trainer'
import { toFen } from '../chess/position'
import { squareMarks, targets } from '../chess/highlights'
import { useDestinationClick } from '../chess/destinationClick'
import { EngineBox } from '../analysis/EngineBox'
import { bestArrow, useEngineLines } from '../analysis/engineLines'
import { EvalBar } from '../analysis/EvalBar'
import { AutoFlipSwitch, FLIP_THIS_BOARD } from '../analysis/AutoFlipSwitch'
import { isAutoFlip, orientationFor, useAutoFlip } from '../chess/autoFlip'
import { needsPromotion, type PendingPromotion, type PromotionPiece } from '../chess/promotion'
import { PromotionPicker } from '../analysis/PromotionPicker'
import { getPuzzleProgress, putPuzzleProgress, type PuzzleProgress, type PuzzleRecord } from '../storage/db'
import './puzzles.css'

interface Props {
  bookHash: string
  puzzles: Puzzle[]
  /** What the reader is still doing to the book (finding diagrams, reading its text), if anything. */
  busy: string | null
  onShowInBook: (p: Puzzle) => void
}

type Filter = 'all' | 'todo' | 'review' | 'solved'
type Feedback = { kind: 'wrong' | 'good' | 'hint' | 'info'; text: string } | null

const REPLY_DELAY = 650
const BLANK: PuzzleRecord = { solved: false, review: false, revealed: false, tries: 0, mistakes: 0, hints: 0, at: 0 }

const label = (p: Puzzle) => `Page ${p.page} · Puzzle ${p.index}`
const sideName = (s: 'w' | 'b') => (s === 'w' ? 'White' : 'Black')

function matches(f: Filter, r: PuzzleRecord | undefined, p: Puzzle) {
  if (f === 'all') return true
  if (f === 'solved') return !!r?.solved
  if (f === 'review') return !!r?.review
  return !!p.solution && !r?.solved
}

export function PuzzleBook({ bookHash, puzzles, busy, onShowInBook }: Props) {
  const [progress, setProgress] = useState<PuzzleProgress | null>(null)
  const progressRef = useRef<PuzzleProgress | null>(null)
  const [picked, setCurrentId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [indexOpen, setIndexOpen] = useState(false)
  const [flipped, setFlipped] = useState(false)

  // Progress, and the puzzle last open (else the first one not solved yet).
  useEffect(() => {
    let live = true
    getPuzzleProgress(bookHash).then((p) => {
      if (!live) return
      progressRef.current = p
      setProgress(p)
    })
    return () => {
      live = false
    }
  }, [bookHash])
  const initial = useMemo(() => {
    if (picked || !progress || !puzzles.length) return null
    const last = progress.last ? puzzles.find((p) => p.id === progress.last) : undefined
    const first =
      puzzles.find((p) => p.solution && !progress.records[p.id]?.solved) ??
      puzzles.find((p) => !problemOf(p)) ?? // (not a board the scan misread, while no solution is read yet)
      puzzles[0]
    return { id: (last ?? first).id, last: !!last }
  }, [picked, progress, puzzles])
  // Kept once known (the last one open, or once the book's solutions are read): solving it must not move the board on.
  if (initial && (initial.last || !busy)) setCurrentId(initial.id)
  const currentId = picked ?? initial?.id ?? null

  const saving = useRef(Promise.resolve())
  function save(next: PuzzleProgress) {
    progressRef.current = next
    setProgress(next)
    saving.current = saving.current.then(() => putPuzzleProgress(next)).catch(() => undefined)
  }
  function record(id: string, change: (r: PuzzleRecord) => Partial<PuzzleRecord>) {
    const p = progressRef.current
    if (!p) return
    const was = p.records[id] ?? BLANK
    save({ ...p, records: { ...p.records, [id]: { ...was, ...change(was), at: Date.now() } } })
  }

  const records = useMemo(() => progress?.records ?? {}, [progress])
  const at = puzzles.findIndex((p) => p.id === currentId)
  const puzzle = at >= 0 ? puzzles[at] : null
  const withSolution = useMemo(() => puzzles.filter((p) => p.solution).length, [puzzles])
  const solvedCount = useMemo(() => puzzles.filter((p) => records[p.id]?.solved).length, [puzzles, records])
  const reviewCount = useMemo(() => puzzles.filter((p) => records[p.id]?.review).length, [puzzles, records])

  function go(id: string) {
    // With automatic orientation on, a hand flip was for the puzzle it was made on: the next one opens from its own
    // side to move. (Off, the flip is kept from puzzle to puzzle, as it always was.)
    if (id !== currentId && isAutoFlip()) setFlipped(false)
    setCurrentId(id)
    setIndexOpen(false)
    const p = progressRef.current
    if (p && p.last !== id) save({ ...p, last: id })
  }
  /** The next (or previous) puzzle the filter keeps, in the book's order. */
  function step(dir: 1 | -1) {
    for (let i = at + dir; i >= 0 && i < puzzles.length; i += dir) {
      if (matches(filter, records[puzzles[i].id], puzzles[i])) return go(puzzles[i].id)
    }
  }
  const hasStep = (dir: 1 | -1) => {
    for (let i = at + dir; i >= 0 && i < puzzles.length; i += dir) if (matches(filter, records[puzzles[i].id], puzzles[i])) return true
    return false
  }

  if (!puzzles.length || !puzzle) {
    return (
      <div className="puzzle-empty">
        <p>{busy ? `${busy}. Puzzles appear here as the diagrams are found.` : 'No diagrams found in this book yet.'}</p>
      </div>
    )
  }

  return (
    <div className="puzzle-book">
      <div className="puzzle-bar">
        <div className="puzzle-progress" title={`${withSolution} of the book's ${puzzles.length} puzzles have a solution the reader matched`}>
          <span>
            <strong>{solvedCount}</strong> / {withSolution || puzzles.length} solved
          </span>
          <div className="puzzle-progress-track">
            <div className="puzzle-progress-fill" style={{ width: `${(100 * solvedCount) / Math.max(1, withSolution || puzzles.length)}%` }} />
          </div>
        </div>
        <div className="puzzle-bar-tools">
          <button className={`chip${filter === 'review' ? ' on' : ''}`} onClick={() => setFilter(filter === 'review' ? 'all' : 'review')} aria-pressed={filter === 'review'}>
            Review{reviewCount ? ` (${reviewCount})` : ''}
          </button>
          <button className={`chip${indexOpen ? ' on' : ''}`} onClick={() => setIndexOpen(!indexOpen)} aria-expanded={indexOpen}>
            ☰ Puzzles
          </button>
        </div>
      </div>
      {busy && <div className="hint puzzle-busy" role="status">{busy}. New puzzles and solutions appear as the book is read.</div>}

      {problemOf(puzzle) ? (
        <UnplayableBoard
          puzzle={puzzle}
          problem={problemOf(puzzle)!}
          flipped={flipped}
          onFlip={() => setFlipped(!flipped)}
          onNext={hasStep(1) ? () => step(1) : null}
          onPrev={hasStep(-1) ? () => step(-1) : null}
          onShowInBook={() => onShowInBook(puzzle)}
        />
      ) : (
        <Trainer
          // A new attempt for each puzzle, and when its solution is matched or changes (the book read again).
          key={`${puzzle.id}:${puzzle.solution?.startFen ?? ''}:${puzzle.solution?.sans.join(' ') ?? ''}`}
          puzzle={puzzle}
          record={records[puzzle.id]}
          flipped={flipped}
          onFlip={() => setFlipped(!flipped)}
          onRecord={(change) => record(puzzle.id, change)}
          onNext={hasStep(1) ? () => step(1) : null}
          onPrev={hasStep(-1) ? () => step(-1) : null}
          onShowInBook={() => onShowInBook(puzzle)}
          filter={filter}
        />
      )}

      {indexOpen && (
        <PuzzleIndex puzzles={puzzles} records={records} current={puzzle.id} filter={filter} onFilter={setFilter} onPick={go} onClose={() => setIndexOpen(false)} />
      )}
    </div>
  )
}

/** Why a puzzle's board can't be played, or null. (One with a solution always can: solutions are matched only to legal
 *  positions.) */
function problemOf(p: Puzzle): string | null {
  return p.solution ? null : unplayable(toFen(p.diagram.placement, p.diagram.sideToMove))
}

/** A board the scan read as no legal position (two kings of a side, a pawn on the back rank...): shown as read, not
 *  played, so the reader sees why and can check it in the book. */
function UnplayableBoard({ puzzle, problem, flipped, onFlip, onNext, onPrev, onShowInBook }: {
  puzzle: Puzzle
  problem: string
  flipped: boolean
  onFlip: () => void
  onNext: (() => void) | null
  onPrev: (() => void) | null
  onShowInBook: () => void
}) {
  const side = puzzle.diagram.sideToMove === 'b' ? 'b' : 'w'
  const auto = useAutoFlip()
  return (
    <div className="puzzle-main">
      <div className="puzzle-board-wrap">
        <div className="puzzle-board">
          <Chessboard
            options={{
              id: 'puzzle',
              position: puzzle.diagram.placement,
              boardOrientation: orientationFor(auto, side, (side === 'w') !== flipped ? 'white' : 'black', flipped),
              allowDragging: false,
              darkSquareStyle: { backgroundColor: 'var(--board-dark)' },
              lightSquareStyle: { backgroundColor: 'var(--board-light)' },
              darkSquareNotationStyle: { color: 'var(--board-light)' },
              lightSquareNotationStyle: { color: 'var(--board-dark)' },
            }}
          />
        </div>
      </div>
      <section className="puzzle-card" aria-label="Puzzle">
        <div className="puzzle-meta">
          <span>{label(puzzle)}</span>
          {puzzle.num && <span className="puzzle-num">No. {puzzle.num}</span>}
        </div>
        <h2 className="puzzle-title">{puzzle.section ?? (puzzle.num ? `Puzzle ${puzzle.num}` : label(puzzle))}</h2>
        <div className="puzzle-feedback info puzzle-unplayable" role="status">
          <p>This board can't be played: the reader's scan of it is not a legal position ({problem}).</p>
          <p className="muted small">It is often a picture that is not a puzzle, or a board misread. Open it in the book to see it as printed.</p>
        </div>
        <div className="puzzle-actions">
          {onNext && (
            <button className="primary next-big" onClick={onNext}>
              Next puzzle
            </button>
          )}
        </div>
        <div className="puzzle-nav">
          <button className="icon" onClick={() => onPrev?.()} disabled={!onPrev} aria-label="Previous puzzle">◀</button>
          <button className="icon" onClick={() => onNext?.()} disabled={!onNext} aria-label="Next puzzle (skip)">▶</button>
          <button className="chip" onClick={onFlip} title={auto ? FLIP_THIS_BOARD : undefined}>Flip board</button>
          <button className="chip" onClick={onShowInBook}>Show in book</button>
        </div>
        <div className="board-options">
          <AutoFlipSwitch />
        </div>
      </section>
    </div>
  )
}

/** Puzzle mode's safety net: an error in it shows a message with the way back to the book, never a blank page. */
export class PuzzleErrorBoundary extends Component<{ onBack: () => void; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error) {
    console.error('Puzzle mode failed:', error)
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="puzzle-empty" role="alert">
        <p>Something went wrong in puzzle mode ({this.state.error.message}).</p>
        <p>
          <button onClick={() => this.setState({ error: null })}>Try again</button>{' '}
          <button className="primary" onClick={this.props.onBack}>Back to the book</button>
        </p>
      </div>
    )
  }
}

interface TrainerProps {
  puzzle: Puzzle
  record: PuzzleRecord | undefined
  flipped: boolean
  onFlip: () => void
  onRecord: (change: (r: PuzzleRecord) => Partial<PuzzleRecord>) => void
  onNext: (() => void) | null
  onPrev: (() => void) | null
  onShowInBook: () => void
  filter: Filter
}

/** One puzzle on the board. Remounted for each puzzle, so an attempt never carries over (nor an engine search). */
function Trainer({ puzzle, record, flipped, onFlip, onRecord, onNext, onPrev, onShowInBook, filter }: TrainerProps) {
  const sol = puzzle.solution
  const d = puzzle.diagram
  const startFen = sol?.startFen ?? toFen(d.placement, d.sideToMove)
  const [attempt, setAttempt] = useState<Attempt>(() => startAttempt(startFen, sol?.sans ?? []))
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [hintSq, setHintSq] = useState<Square | null>(null)
  const [selected, setSelected] = useState<Square | null>(null)
  const [wrongSq, setWrongSq] = useState<Square | null>(null)
  // Free analysis once the puzzle is over (solved, or its solution shown), and from the start for a puzzle the book
  // gives no solution for: the moves on the board, either side's, and how many of them are shown. Null: it follows
  // the attempt (the book's line as far as it has got).
  const [explore, setExplore] = useState<Study | null>(null)
  const finished = useRef(false)

  const side = solverSide(attempt)
  const turn = sol ? turnOf(attempt) : 'solver'
  const done = !!sol && turn === 'done'
  const analyzing = !sol || done || explore !== null
  const study: Study = explore ?? { line: attempt.line, ply: sol ? attempt.ply : 0 }
  const game = useMemo(
    () => (analyzing ? playLine(startFen, study.line, study.ply) : positionAt(attempt)),
    [analyzing, startFen, study.line, study.ply, attempt],
  )
  const fen = game.fen()
  const { clickDestination, clearFlash, flashingSquares, isFlashing } = useDestinationClick(fen)
  const lastMove = game.history({ verbose: true }).at(-1)
  // From the solver's side, the puzzle's side to move (or the other, flipped by hand), for the whole puzzle: the
  // replies, the analysis after it and stepping through its moves never turn the board. With automatic orientation on
  // a hand flip holds for this puzzle only (see `go` in PuzzleBook).
  const auto = useAutoFlip()
  const orientation = orientationFor(auto, side, (side === 'w') !== flipped ? 'white' : 'black', flipped)
  const canMove = analyzing ? !game.isGameOver() : turn === 'solver'
  // Stockfish only once the puzzle is over: while it is being solved the engine is never asked.
  const engine = useEngineLines(fen, analyzing)

  // The book's reply, a moment after the solver's move (the board takes no move meanwhile).
  useEffect(() => {
    if (!sol || analyzing || turnOf(attempt) !== 'reply') return
    const t = setTimeout(() => {
      const reply = nextMove(attempt)
      setAttempt(playReply(attempt))
      setFeedback({ kind: 'good', text: `${sideName(side === 'w' ? 'b' : 'w')} replies ${reply?.san}. Your move.` })
    }, REPLY_DELAY)
    return () => clearTimeout(t)
  }, [attempt, sol, side, analyzing])

  // The line complete: saved once per attempt.
  useEffect(() => {
    // (Only a line that was played: an attempt with no moves is never complete.)
    if (!sol || !attempt.line.length || attempt.ply === 0 || turnOf(attempt) !== 'done' || finished.current) return
    finished.current = true
    if (attempt.revealed) onRecord((r) => ({ tries: r.tries + 1 }))
    else onRecord((r) => ({ solved: true, review: attempt.mistakes > 0 || attempt.hints > 0, revealed: false, tries: r.tries + 1 }))
  }, [attempt, sol, onRecord])

  // Escape drops the selected piece; in analysis the arrow keys step through the moves.
  // (Listened to afresh after each render, so the keys always act on the board as it is shown.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea')) return
      if (e.key === 'Escape') {
        if (!selected && !isFlashing) return
        setSelected(null)
        clearFlash()
      } else if (analyzing && e.key === 'ArrowLeft') view(study.ply - 1)
      else if (analyzing && e.key === 'ArrowRight') view(study.ply + 1)
      else if (analyzing && e.key === 'Home') view(0)
      else if (analyzing && e.key === 'End') view(study.line.length)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /** Shows the position after `ply` moves of the line on the board (the book's line, until a move leaves it). */
  function view(ply: number, line = study.line) {
    setSelected(null)
    clearFlash()
    setExplore({ line, ply: Math.max(0, Math.min(line.length, ply)) })
  }

  /** A move in analysis, for either side: the same move as the line's next one steps along it, any other starts a
   *  new line from here. */
  function play(san: string) {
    const { line, ply } = study
    view(ply + 1, line[ply] === san ? line : [...line.slice(0, ply), san])
  }

  function move(from: Square, to: Square, promotion?: PromotionPiece): boolean {
    setSelected(null)
    clearFlash()
    if (!canMove) return false
    // A pawn reaching its last rank: the reader picks the piece first (nothing is played, or judged, until then).
    if (!promotion && needsPromotion(game, from, to)) {
      setPromo({ fen, from, to })
      return false
    }
    if (analyzing) {
      try {
        play(new Chess(fen).move({ from, to, promotion }).san)
        return true
      } catch {
        return false
      }
    }
    const r = tryMove(attempt, from, to, promotion)
    if (r.kind === 'illegal' || r.kind === 'locked') return false
    setHintSq(null)
    if (r.kind === 'wrong') {
      setAttempt(r.attempt)
      setWrongSq(to)
      setTimeout(() => setWrongSq(null), 700)
      setFeedback({ kind: 'wrong', text: `${r.san} is not the book's move. Try again.` })
      onRecord((x) => ({ review: true, mistakes: x.mistakes + 1 }))
      return false
    }
    setAttempt(r.attempt)
    if (r.turn === 'done') setFeedback(r.mate ? { kind: 'good', text: `${r.san} is mate as well. The book gives ${attempt.line[attempt.ply]}.` } : null)
    else setFeedback({ kind: 'good', text: `${r.san} is right.` })
    return true
  }

  // The board picks a piece up on every press of the mouse, so a click on a piece is a pick-up, a drop on its own
  // square, then the click: the pick-up selects it (see onPieceDrag), and the click that follows must not undo that.
  const pressed = useRef<Square | null>(null)
  // A promotion waiting for the reader's piece, only on the position it was tried on.
  const [promo, setPromo] = useState<PendingPromotion | null>(null)
  const promoting = canMove && promo?.fen === fen ? promo : null
  function onPieceDrag({ square }: { square: string | null }) {
    const sq = square as Square | null
    pressed.current = sq !== selected ? sq : null
    setSelected(sq)
    clearFlash()
  }
  function onDrop({ sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean {
    if (!targetSquare || targetSquare === sourceSquare) return false
    pressed.current = null
    return move(sourceSquare as Square, targetSquare as Square)
  }
  /** While solving, a destination can also be picked before the piece. */
  function onSquareClick({ square }: { square: string }) {
    const sq = square as Square
    const justPicked = pressed.current === sq
    pressed.current = null
    if (!canMove) return setSelected(null)
    if (justPicked) return
    if (selected && targets(game, selected).some((t) => t.square === sq)) {
      move(selected, sq)
      return
    }
    const own = game.get(sq)?.color === game.turn()
    if (own || selected || analyzing) {
      setSelected(own && selected !== sq ? sq : null)
      clearFlash()
      return
    }
    clickDestination(game, sq, move)
  }

  function askHint() {
    const h = hint(attempt)
    if (!h) return
    setAttempt(h.attempt)
    setHintSq(h.square)
    setFeedback({ kind: 'hint', text: `Move your ${h.piece} on ${h.square}.` })
    onRecord((x) => ({ review: true, hints: x.hints + 1 }))
  }
  function showSolution() {
    setAttempt(reveal(attempt))
    view(attempt.ply, attempt.line)
    setHintSq(null)
    setFeedback(null)
    onRecord(() => ({ review: true, revealed: true }))
  }
  function startOver() {
    // After a finished line: a new attempt. During one (or with the solution shown): back to the start, keeping what
    // it has cost. Either way the puzzle is solved again by the rules, not analyzed.
    finished.current = false
    setAttempt(turnOf(attempt) === 'done' ? startAttempt(startFen, sol?.sans ?? []) : retry(attempt))
    setExplore(null)
    setSelected(null)
    clearFlash()
    setHintSq(null)
    setFeedback(null)
  }

  const styles = squareMarks(game, { selected, lastMove })
  if (hintSq) styles[hintSq] = { ...styles[hintSq], boxShadow: 'inset 0 0 0 4px var(--board-mark-hint)' }
  if (wrongSq) styles[wrongSq] = { background: 'var(--board-mark-wrong)' }

  const solvedHere = done && !attempt.revealed
  // Where the board is against the book's line: on it up to `ply`, or a line of the reader's own from `branch` on.
  const branch = sol ? firstDifference(study.line, attempt.line) : Infinity
  const offBook = analyzing && branch < study.line.length
  const moves = numberedLine(startFen, study.line)

  return (
    <div className="puzzle-main">
      <div className="puzzle-board-wrap">
        {analyzing && engine.on && <EvalBar line={engine.lines[0]} orientation={orientation} />}
        <div className="puzzle-board">
          <Chessboard
            options={{
              id: 'puzzle',
              position: fen,
              boardOrientation: orientation,
              onPieceDrop: onDrop,
              onSquareClick,
              // Dragging a piece shows where it can go, as a click does.
              onPieceDrag,
              allowDragging: canMove,
              canDragPiece: ({ piece }) => canMove && piece.pieceType[0] === game.turn(),
              squareStyles: styles,
              squareRenderer: flashingSquares(styles),
              arrows: analyzing && engine.on ? bestArrow(engine.lines) : [],
              animationDurationInMs: 200,
              darkSquareStyle: { backgroundColor: 'var(--board-dark)' },
              lightSquareStyle: { backgroundColor: 'var(--board-light)' },
              darkSquareNotationStyle: { color: 'var(--board-light)' },
              lightSquareNotationStyle: { color: 'var(--board-dark)' },
            }}
          />
          {promoting && (
            <PromotionPicker
              to={promoting.to}
              color={game.turn()}
              orientation={orientation}
              onPick={(p) => {
                setPromo(null)
                move(promoting.from, promoting.to, p)
              }}
              onCancel={() => setPromo(null)}
            />
          )}
        </div>
      </div>

      <section className="puzzle-card" aria-label="Puzzle">
        <div className="puzzle-meta">
          <span>{label(puzzle)}</span>
          {puzzle.num && <span className="puzzle-num">No. {puzzle.num}</span>}
          <span className="puzzle-state">{stateLabel(record)}</span>
        </div>
        <h2 className="puzzle-title">{puzzle.section ?? (puzzle.num ? `Puzzle ${puzzle.num}` : label(puzzle))}</h2>
        {sol?.source && <div className="muted small puzzle-source">{sol.source}</div>}

        <div className={`puzzle-turn${done ? ' complete' : ''}`} role="status">
          {done && !explore ? (
            'Line complete'
          ) : analyzing ? (
            <>
              <span className={`turn-dot ${game.turn()}`} /> {game.isCheckmate() ? 'Checkmate' : game.isGameOver() ? 'Game over' : `${sideName(game.turn())} to move`}
              {sol && <span className="muted small"> · analysis</span>}
            </>
          ) : turn === 'reply' ? (
            <>
              <span className={`turn-dot ${side === 'w' ? 'b' : 'w'}`} /> {sideName(side === 'w' ? 'b' : 'w')} is replying…
            </>
          ) : (
            <>
              <span className={`turn-dot ${game.turn()}`} /> {sideName(game.turn())} to move
            </>
          )}
        </div>

        {!sol ? (
          <div className="puzzle-feedback info">
            <p>No solution for this puzzle was found in the book.</p>
            <p className="muted small">
              The reader matches a solution only when the book prints one under this puzzle's number and its moves can be
              played from this position. You can still analyze the position here, or open it in the book.
            </p>
          </div>
        ) : (
          !analyzing && <p className="puzzle-prompt">Find the best move or continuation.</p>
        )}

        {feedback && !explore && <div className={`puzzle-feedback ${feedback.kind}`} role="status">{feedback.text}</div>}

        {sol && analyzing && (
          <div className="puzzle-solved">
            {solvedHere ? <strong className="solved-mark">Solved.</strong> : <strong>Solution shown.</strong>}
            {solvedHere && (attempt.mistakes > 0 || attempt.hints > 0) && (
              <span className="muted small">
                {[attempt.mistakes && `${attempt.mistakes} wrong move${attempt.mistakes > 1 ? 's' : ''}`, attempt.hints && `${attempt.hints} hint${attempt.hints > 1 ? 's' : ''}`].filter(Boolean).join(', ')}: kept for review.
              </span>
            )}
            <span className="muted small">Move any piece, for either side, to analyze.</span>
          </div>
        )}

        {analyzing && (
          <>
            <div className="puzzle-line" aria-label={sol ? 'Solution' : 'Moves'}>
              {moves.map((m, i) => (
                <button
                  key={i}
                  className={`move-pill${i >= branch ? ' variation' : i % 2 === 0 ? ' own' : ''}${study.ply === i + 1 ? ' current' : ''}`}
                  onClick={() => view(i + 1)}
                  title={i >= branch ? 'Your move: show the position after it' : 'Show the position after this move'}
                >
                  {m.label && <span className="muted">{m.label}</span>}
                  {m.san}
                </button>
              ))}
              {!moves.length && <span className="muted small">Move the pieces to analyze.</span>}
            </div>
            <div className="puzzle-steps" role="group" aria-label="Moves">
              <button className="icon" onClick={() => view(0)} disabled={study.ply === 0} aria-label="Puzzle start">|◀</button>
              <button className="icon" onClick={() => view(study.ply - 1)} disabled={study.ply === 0} aria-label="Previous move">◀</button>
              <button className="icon" onClick={() => view(study.ply + 1)} disabled={study.ply >= study.line.length} aria-label="Next move">▶</button>
              <button className="icon" onClick={() => view(study.line.length)} disabled={study.ply >= study.line.length} aria-label="Last move">▶|</button>
              {sol && offBook && (
                <button className="chip" onClick={() => view(Math.min(study.ply, branch), attempt.line)}>Back to the book's line</button>
              )}
            </div>
            <EngineBox fen={fen} on={engine.on} lines={engine.lines} depth={engine.depth} onPlay={play} />
          </>
        )}
        {analyzing && sol && (
          <details className="puzzle-notes">
            <summary>The book's solution text</summary>
            <p>{sol.text}</p>
          </details>
        )}

        <div className="puzzle-actions">
          {sol && !analyzing && (
            <>
              <button onClick={askHint} disabled={turn !== 'solver'}>Hint</button>
              <button onClick={showSolution}>Solution</button>
            </>
          )}
          {sol && (attempt.ply > 0 || analyzing || feedback?.kind === 'wrong') && (
            <button onClick={startOver}>{done ? 'Try again' : 'Retry'}</button>
          )}
          {onNext && analyzing && (
            <button className="primary next-big" onClick={onNext}>
              Next puzzle{filter === 'review' ? ' to review' : ''}
            </button>
          )}
        </div>

        <div className="puzzle-nav">
          <button className="icon" onClick={() => onPrev?.()} disabled={!onPrev} aria-label="Previous puzzle">◀</button>
          <button className="icon" onClick={() => onNext?.()} disabled={!onNext} aria-label="Next puzzle (skip)">▶</button>
          <button className="chip" onClick={onFlip} title={auto ? FLIP_THIS_BOARD : undefined}>Flip board</button>
          <button className="chip" onClick={onShowInBook}>Show in book</button>
        </div>
        <div className="board-options">
          <AutoFlipSwitch />
        </div>
      </section>
    </div>
  )
}

interface Study {
  line: string[]
  ply: number
}

/** The position after the first `ply` moves of `line` from `fen`. */
function playLine(fen: string, line: string[], ply: number): Chess {
  const g = new Chess(fen)
  for (const san of line.slice(0, ply)) g.move(san)
  return g
}

/** How many moves two lines share from the start. */
function firstDifference(a: string[], b: string[]): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

function stateLabel(r: PuzzleRecord | undefined) {
  if (!r) return ''
  if (r.solved && !r.review) return '✓ Solved'
  if (r.solved) return '✓ Solved · review'
  if (r.revealed) return 'Solution seen'
  if (r.review) return 'Review'
  return ''
}

function PuzzleIndex({
  puzzles,
  records,
  current,
  filter,
  onFilter,
  onPick,
  onClose,
}: {
  puzzles: Puzzle[]
  records: Record<string, PuzzleRecord>
  current: string
  filter: Filter
  onFilter: (f: Filter) => void
  onPick: (id: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  // Chapters folded away by the reader (a search unfolds them all).
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const groups = useMemo(() => groupPuzzles(puzzles), [puzzles])
  const shown = groups
    .map((g) => ({ ...g, shown: g.puzzles.filter((p) => matches(filter, records[p.id], p) && matchesQuery(p, query)) }))
    .filter((g) => g.shown.length)
  const toggle = (key: string) => {
    const next = new Set(folded)
    if (!next.delete(key)) next.add(key)
    setFolded(next)
  }
  const currentRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: 'center' })
  }, [])
  return (
    <aside className="puzzle-index" aria-label="Puzzle index">
      <header>
        <strong>Puzzles</strong>
        <button className="icon" onClick={onClose} aria-label="Close the puzzle index">✕</button>
      </header>
      <div className="puzzle-filters" role="tablist">
        {(['all', 'todo', 'review', 'solved'] as Filter[]).map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className={`chip${filter === f ? ' on' : ''}`} onClick={() => onFilter(f)}>
            {{ all: 'All', todo: 'To solve', review: 'Review', solved: 'Solved' }[f]}
          </button>
        ))}
      </div>
      <input
        className="puzzle-search"
        placeholder="Puzzle number, page or chapter"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Find a puzzle by its number, page or chapter"
      />
      <div className="puzzle-list">
        {shown.length === 0 && <p className="muted small">No puzzles here.</p>}
        {shown.map((g) => {
          const open = !folded.has(g.key) || !!query.trim()
          const solved = g.puzzles.filter((p) => records[p.id]?.solved).length
          return (
            <section key={g.key} className="puzzle-group" aria-label={g.title}>
              <button className="puzzle-group-head" onClick={() => toggle(g.key)} aria-expanded={open}>
                <span className="puzzle-group-caret" aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="puzzle-group-title">{g.title}</span>
                <span className="puzzle-group-count" title={`${solved} of its ${g.puzzles.length} puzzles solved`}>
                  {g.shown.length < g.puzzles.length ? `${g.shown.length} of ${g.puzzles.length}` : g.puzzles.length}
                  {g.key.startsWith('p:') ? '' : g.first !== g.last ? ` · pp. ${g.first}–${g.last}` : ` · p. ${g.first}`}
                </span>
              </button>
              {open && (
                <div className="puzzle-group-items">
                  {g.shown.map((p) => {
                    const r = records[p.id]
                    const mark = !p.solution ? 'none' : r?.solved ? (r.review ? 'review' : 'solved') : r?.revealed ? 'seen' : r?.review ? 'review' : 'todo'
                    return (
                      <button
                        key={p.id}
                        ref={p.id === current ? currentRef : undefined}
                        className={`puzzle-item ${mark}${p.id === current ? ' current' : ''}`}
                        onClick={() => onPick(p.id)}
                        title={`${p.num ? `No. ${p.num} · ` : ''}${label(p)}${p.solution ? '' : ' · no solution found'}`}
                        aria-label={p.num ? `Puzzle No. ${p.num}, page ${p.page}` : `Page ${p.page}, puzzle ${p.index}`}
                      >
                        {/* The book's own number; a board it prints none for, by its place on its page. */}
                        <span className="puzzle-item-num">{p.num ?? `${p.index}`}</span>
                        <small>p. {p.page}</small>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
      <p className="muted small puzzle-legend">
        <i className="swatch solved" /> solved <i className="swatch review" /> review <i className="swatch seen" /> solution seen <i className="swatch none" /> no
        solution found
      </p>
    </aside>
  )
}
