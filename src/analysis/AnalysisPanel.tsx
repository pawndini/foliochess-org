// Analysis board, laid out like the familiar online analysis boards:
// side-to-move switch and flip above the board, move arrows and a menu below,
// an engine switch, best lines, and the move list.
// Built to be shared with the gambit site later: it only needs a FEN in
// and reports edits out, with no knowledge of books or PDFs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Chess, type Square } from 'chess.js'
import { Chessboard, type PieceDropHandlerArgs } from 'react-chessboard'
import { EngineBox } from './EngineBox'
import { bestArrow, numbered, useEngineLines } from './engineLines'
import { squareMarks, targets } from '../chess/highlights'
import { useDestinationClick } from '../chess/destinationClick'
import { checkPosition, flipPlacement, getSquare, setSquare, toFen } from '../chess/position'
import type { Orientation, Side } from '../chess/types'
import { EvalBar } from './EvalBar'
import { AutoFlipSwitch, FLIP_THIS_BOARD } from './AutoFlipSwitch'
import { orientationFor, useAutoFlip } from '../chess/autoFlip'
import { needsPromotion, type PendingPromotion, type PromotionPiece } from '../chess/promotion'
import { PromotionPicker } from './PromotionPicker'
import { exportGameToLichess, lichessAnalysisUrl } from './lichess'
import './analysis.css'

export interface AnalysisPanelProps {
  placement: string
  sideToMove: Side
  orientation: Orientation
  /** Per-square confidence, A1..H8, to mark doubtful squares in edit mode. */
  confidences?: number[]
  /** Shown above the board (e.g. "Page 12 · side to move from caption"). */
  subtitle?: string
  /** Opens straight into the editor (e.g. when the read looks wrong). */
  startInEdit?: boolean
  onSave?: (next: { placement: string; sideToMove: Side; orientation: Orientation }) => void
  onDelete?: () => void
  onClose: () => void
  /** Set for a diagram from a book: enables "Report a misread". */
  report?: { book?: string; page?: number }
  /** A full FEN for the start position (keeps castling rights and move numbers from a game). */
  startFen?: string
  /** Moves to load from the start position, and how many of them to show played. */
  initialLine?: string[]
  initialPly?: number
  /** Told how many of `initialLine`'s moves are on the board while the board follows that line, or null once it
   *  leaves it (an own move, an edited position). Lets the book highlight the move that is shown. */
  onPlyChange?: (ply: number | null) => void
  /** The whole game the shown moves belong to, as PGN, and how many moves its main line has: with more than one,
   *  "Export game to Lichess" imports it there. */
  game?: { pgn: string; moves: number } | null
}

import { misreadHref as buildMisreadHref } from '../feedback'

const PALETTE = ['K', 'Q', 'R', 'B', 'N', 'P', 'k', 'q', 'r', 'b', 'n', 'p'] as const
const GLYPH: Record<string, string> = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
}
const NO_MOVES: string[] = []

interface Playback {
  ply: number
  /** A line played by the reader. An edited position or free board has no book ply to return to. */
  custom: { moves: string[]; forkAt: number | null } | null
}

/** react-chessboard piece codes ("wP", "bk") to FEN letters. */
function fromPieceType(t: string): string {
  return t[0] === 'w' ? t[1].toUpperCase() : t[1].toLowerCase()
}

function squareName(index: number): string {
  // A1..H8 order: index = rank * 8 + file
  return String.fromCharCode(97 + (index % 8)) + (Math.floor(index / 8) + 1)
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <span className="switch-track"><span className="switch-knob" /></span>
      <span>{label}</span>
    </button>
  )
}

export function AnalysisPanel(props: AnalysisPanelProps) {
  const misreadHref = () =>
    props.report
      ? buildMisreadHref({
          ...props.report,
          fenAsRead: `${props.placement} ${props.sideToMove} - - 0 1`,
          fenNow: `${placement} ${side} - - 0 1`,
        })
      : null
  const [placement, setPlacement] = useState(props.placement)
  const [side, setSide] = useState<Side>(props.sideToMove)
  const [orientation, setOrientation] = useState<Orientation>(props.orientation)
  const [mode, setMode] = useState<'analyze' | 'edit'>(
    props.startInEdit || !checkPosition(props.placement, props.sideToMove).ok ? 'edit' : 'analyze',
  )
  const [brush, setBrush] = useState<string | null>('P')
  const book = props.initialLine
  const [playback, setPlayback] = useState<Playback>(() => ({ ply: props.initialPly ?? 0, custom: null }))
  const line = playback.custom?.moves ?? book ?? NO_MOVES
  const ply = Math.min(playback.ply, line.length)
  const forkAt = playback.custom?.forkAt ?? null
  const [menu, setMenu] = useState(false)
  const [copied, setCopied] = useState<'FEN' | 'PGN' | null>(null)
  const [exported, setExported] = useState<'busy' | { url: string; imported: boolean; opened: boolean } | null>(null)
  // The side to move when the panel opened (at the move it opened on, for a move in the book): what automatic
  // orientation shows the board from, whoever is to move later. A new position set up here takes its own.
  const [entry, setEntry] = useState<Side>(() => {
    try {
      const g = new Chess(props.startFen ?? toFen(props.placement, props.sideToMove))
      for (const m of (props.initialLine ?? []).slice(0, props.initialPly ?? 0)) g.move(m)
      return g.turn()
    } catch {
      return props.sideToMove
    }
  })
  const [viewFlipped, setViewFlipped] = useState(false) // "Flip orientation" while automatic orientation is on

  const dirty = placement !== props.placement || side !== props.sideToMove || orientation !== props.orientation
  const check = useMemo(() => checkPosition(placement, side), [placement, side])
  const startFen = props.startFen && placement === props.placement && side === props.sideToMove ? props.startFen : toFen(placement, side)

  // Position after the first `ply` moves of the line.
  const game = useMemo(() => {
    if (!check.ok) return null
    try {
      const g = new Chess(startFen)
      for (const m of line.slice(0, ply)) g.move(m)
      return g
    } catch {
      return null
    }
  }, [startFen, line, ply, check.ok])
  const fen = game?.fen() ?? startFen
  const { clickDestination, clearFlash, flashingSquares } = useDestinationClick(fen)
  const lastMove = game?.history({ verbose: true }).at(-1)
  // The board as shown. With automatic orientation on: from the side to move when this diagram (or move) was opened,
  // kept while moves are played or stepped through, and turned round by "Flip orientation" for this board only (this
  // panel is mounted afresh for each diagram and move, so the next one opens from its own side to move). Off: as the
  // book prints it (or as flipped here). Only the view turns: `orientation` is what "Save" keeps.
  // The editor always shows the book's orientation, to match the board against the printed one.
  const autoFlip = useAutoFlip() && mode === 'analyze'
  const shown = orientationFor(autoFlip, entry, orientation, viewFlipped)

  // The app's one engine (started, and downloaded, only once the reader turns it on) analyzes this board's position;
  // a new position, or this panel closing, stops the search for the old one.
  const { on: engineOn, lines, depth } = useEngineLines(fen, mode === 'analyze' && !!game)
  // The piece clicked (or being dragged) to see where it can go: only ever on the position it was picked on.
  const [pick, setPick] = useState<{ fen: string; square: Square } | null>(null)
  const selected = mode === 'analyze' && pick?.fen === fen ? pick.square : null
  // A pawn moved to its last rank waits here for the reader's piece; any other position shown drops it.
  const [promo, setPromo] = useState<PendingPromotion | null>(null)
  const promoting = mode === 'analyze' && promo?.fen === fen ? promo : null
  // A press on a piece picks it up (and selects it); the click that ends the press must not drop it again.
  const pressed = useRef<Square | null>(null)
  function onPieceDrag({ square }: { square: string | null }) {
    const sq = mode === 'analyze' ? (square as Square | null) : null
    pressed.current = sq !== selected ? sq : null
    setPick(sq ? { fen, square: sq } : null)
    clearFlash()
  }

  // Where the board is on the book's line, for the reader to highlight that move in the text.
  const onBook =
    !!book && placement === props.placement && side === props.sideToMove && ply <= book.length && line.slice(0, ply).every((m, i) => m === book[i])
  const bookPly = onBook ? ply : null
  const onPlyChange = useRef(props.onPlyChange)
  onPlyChange.current = props.onPlyChange
  useEffect(() => {
    onPlyChange.current?.(bookPly)
  }, [bookPly])

  const seek = useCallback((target: (ply: number, end: number) => number) => {
    pressed.current = null
    setPick(null)
    clearFlash()
    setPlayback((current) => {
      const end = (current.custom?.moves ?? book ?? NO_MOVES).length
      const ply = Math.max(0, Math.min(end, target(Math.min(current.ply, end), end)))
      const forkAt = current.custom?.forkAt
      // Returning to the shared position restores the book continuation for the next forward step.
      return { ply, custom: forkAt != null && ply <= forkAt ? null : current.custom }
    })
  }, [book, clearFlash])

  const backToBook = useCallback(() => {
    if (forkAt === null) return
    setPromo(null)
    seek(() => forkAt)
  }, [forkAt, seek])

  // The keyboard and toolbar navigate the same line.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target
      if (mode !== 'analyze' || (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest('input, textarea, select')))) return
      if (e.key === 'Escape') {
        setPick(null)
        clearFlash()
        return
      }
      if (e.key === 'ArrowLeft') seek((p) => p - 1)
      else if (e.key === 'ArrowRight') seek((p) => p + 1)
      else if (e.key === 'ArrowUp' || e.key === 'Home') seek(() => 0)
      else if (e.key === 'ArrowDown' || e.key === 'End') seek((_, end) => end)
      else if (forkAt !== null && !e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') backToBook()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, seek, clearFlash, forkAt, backToBook])

  /** Continue the current line or start a branch from the position shown. */
  function play(san: string) {
    clearFlash()
    if (line[ply] === san) {
      seek((p) => p + 1)
      return
    }
    setPick(null)
    const origin = playback.custom ? forkAt : book ? ply : null
    setPlayback({ ply: ply + 1, custom: { moves: [...line.slice(0, ply), san], forkAt: origin } })
  }

  function onDrop({ sourceSquare, targetSquare, piece }: PieceDropHandlerArgs): boolean {
    if (mode === 'edit') {
      const p = getSquare(placement, sourceSquare)
      let next = setSquare(placement, sourceSquare, null)
      if (targetSquare) next = setSquare(next, targetSquare, p ?? fromPieceType(piece.pieceType))
      setPlacement(next)
      resetLine()
      return true
    }
    if (!game || !targetSquare || targetSquare === sourceSquare) return false
    pressed.current = null
    return tryPlay(sourceSquare as Square, targetSquare as Square)
  }

  /** Plays `from` → `to` if it is legal; a promotion first asks which piece (the board is unchanged until then). */
  function tryPlay(from: Square, to: Square, promotion?: PromotionPiece): boolean {
    if (!game) return false
    if (!promotion && needsPromotion(game, from, to)) {
      setPromo({ fen, from, to })
      return false
    }
    try {
      play(new Chess(fen).move({ from, to, promotion }).san)
      return true
    } catch {
      return false
    }
  }

  function onSquareClick({ square }: { square: string }) {
    if (mode !== 'edit') {
      // An explicitly picked piece takes priority over the destination shortcut.
      if (!game) return
      const sq = square as Square
      const justPicked = pressed.current === sq
      pressed.current = null
      if (justPicked) return
      if (selected && targets(game, selected).some((t) => t.square === sq)) {
        setPick(null)
        tryPlay(selected, sq)
        return
      }
      const own = game.get(sq)?.color === game.turn()
      if (own || selected) {
        setPick(own && selected !== sq ? { fen, square: sq } : null)
        clearFlash()
      } else {
        clickDestination(game, sq, tryPlay)
      }
      return
    }
    const current = getSquare(placement, square)
    setPlacement(setSquare(placement, square, current === brush ? null : brush))
    // A new position: the moves played from the old one go (as when a piece is dragged).
    resetLine()
  }

  function resetLine(start: Side = side) {
    clearFlash()
    setPlayback({ ply: 0, custom: { moves: [], forkAt: null } })
    setEntry(start)
  }

  function setSideToMove(s: Side) {
    setSide(s)
    resetLine(s)
  }

  const squareStyles: Record<string, React.CSSProperties> = mode === 'analyze' && game ? squareMarks(game, { selected, lastMove }) : {}
  if (mode === 'edit' && props.confidences && placement === props.placement) {
    props.confidences.forEach((c, i) => {
      if (c < 0.7) squareStyles[squareName(i)] = { boxShadow: 'inset 0 0 0 3px var(--board-mark-doubtful)' }
    })
  }

  const best = lines[0]
  const arrows = mode === 'analyze' ? bestArrow(lines) : []

  const lichessUrl = lichessAnalysisUrl(fen)
  // Only a game of more than one move is worth exporting whole; one move stays a position, as a diagram does.
  const bookGame = props.game && props.game.moves > 1 ? props.game : null

  async function copy(what: 'FEN' | 'PGN', text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(what)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      /* clipboard blocked: the FEN box below is selectable */
    }
    setMenu(false)
  }

  async function exportGame() {
    if (!bookGame || exported === 'busy') return
    setExported('busy')
    setExported(await exportGameToLichess(bookGame.pgn))
  }

  const moveList = game || line.length ? numbered(startFen, line) : []

  return (
    <div className="analysis">
      <header className="analysis-head">
        <div className="analysis-title">
          <strong>{mode === 'edit' ? 'Edit position' : 'Analysis'}</strong>
          {props.subtitle && <span className="muted small">{props.subtitle}</span>}
        </div>
        <button className="icon" aria-label="Close the analysis window" onClick={props.onClose}>✕</button>
      </header>

      <div className="analysis-controls">
        <Switch on={side === 'w'} onChange={(w) => setSideToMove(w ? 'w' : 'b')} label={side === 'w' ? 'White to play' : 'Black to play'} />
        <button
          className="chip"
          onClick={() => (autoFlip ? setViewFlipped(!viewFlipped) : setOrientation(orientation === 'white' ? 'black' : 'white'))}
          title={autoFlip ? FLIP_THIS_BOARD : undefined}
        >
          Flip orientation
        </button>
        <button
          className={`chip icon-chip${mode === 'edit' ? ' on' : ''}`}
          onClick={() => {
            clearFlash()
            setMode(mode === 'edit' ? 'analyze' : 'edit')
          }}
          disabled={mode === 'edit' && !check.ok}
          title={mode === 'edit' ? 'Done editing' : 'Edit the position'}
          aria-label={mode === 'edit' ? 'Done editing' : 'Edit the position'}
        >
          {mode === 'edit' ? '✓' : '✎'}
        </button>
      </div>
      {mode === 'analyze' && (
        <div className="board-options">
          <AutoFlipSwitch />
        </div>
      )}

      <div className="analysis-board-row">
        {mode === 'analyze' && engineOn && <EvalBar line={best} orientation={shown} />}
        <div className="analysis-board">
          <Chessboard
            options={{
              id: 'analysis',
              position: mode === 'edit' ? toFen(placement, side) : fen,
              boardOrientation: shown,
              onPieceDrop: onDrop,
              onSquareClick,
              onPieceDrag,
              allowDragOffBoard: mode === 'edit',
              squareStyles,
              squareRenderer: mode === 'analyze' ? flashingSquares(squareStyles) : undefined,
              arrows,
              animationDurationInMs: 150,
              darkSquareStyle: { backgroundColor: 'var(--board-dark)' },
              lightSquareStyle: { backgroundColor: 'var(--board-light)' },
              darkSquareNotationStyle: { color: 'var(--board-light)' },
              lightSquareNotationStyle: { color: 'var(--board-dark)' },
            }}
          />
          {promoting && game && (
            <PromotionPicker
              to={promoting.to}
              color={game.turn()}
              orientation={shown}
              onPick={(p) => {
                setPromo(null)
                tryPlay(promoting.from, promoting.to, p)
              }}
              onCancel={() => setPromo(null)}
            />
          )}
        </div>
      </div>

      {mode === 'analyze' && (
        <div className="navbar">
          <button className="icon" onClick={() => seek(() => 0)} disabled={ply === 0} aria-label="First move">|◀</button>
          <button className="icon" onClick={() => seek((p) => p - 1)} disabled={ply === 0} aria-label="Previous move">◀</button>
          <button className="icon" onClick={() => seek((p) => p + 1)} disabled={ply >= line.length} aria-label="Next move">▶</button>
          <button className="icon" onClick={() => seek((_, end) => end)} disabled={ply >= line.length} aria-label="Last move">▶|</button>
          <button className={`icon${menu ? ' on' : ''}`} onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}>☰</button>
        </div>
      )}

      {mode === 'analyze' && forkAt !== null && (
        <button className="chip back-to-book" onClick={backToBook} aria-keyshortcuts="B">
          Back to book <kbd aria-hidden="true">B</kbd>
        </button>
      )}

      {menu && mode === 'analyze' && (
        <div className="menu" role="menu">
          <a role="menuitem" href={lichessUrl} target="_blank" rel="noreferrer" onClick={() => setMenu(false)}>Open in Lichess ↗</a>
          <button role="menuitem" onClick={() => copy('FEN', fen)}>Copy FEN</button>
          {bookGame && <button role="menuitem" onClick={() => copy('PGN', bookGame.pgn)}>Copy game PGN</button>}
          <button role="menuitem" onClick={() => { setMode('edit'); setMenu(false) }}>Edit position</button>
          {props.onSave && (
            <button role="menuitem" disabled={!dirty || !check.ok} onClick={() => props.onSave?.({ placement, sideToMove: side, orientation })}>
              Save side to move and orientation
            </button>
          )}
          {props.report && (
            <a role="menuitem" href={misreadHref() ?? undefined} target="_blank" rel="noreferrer" onClick={() => setMenu(false)}>
              Report a misread ↗
            </a>
          )}
          {props.onDelete && <button role="menuitem" className="danger" onClick={props.onDelete}>Remove diagram</button>}
        </div>
      )}
      {copied && <div className="muted small">{copied} copied.</div>}

      {!check.ok && (
        <div className="warn">
          {check.problems.map((p) => <div key={p}>{p}</div>)}
          <div className="muted">Fix the position in the editor to analyze it.</div>
        </div>
      )}

      {mode === 'edit' ? (
        <div className="editor">
          <div className="palette">
            {PALETTE.map((p) => (
              <button key={p} className={brush === p ? 'on' : ''} onClick={() => setBrush(p)} aria-label={`Place ${p}`}>
                <span className="glyph">{GLYPH[p]}</span>
              </button>
            ))}
            <button className={brush === null ? 'on' : ''} onClick={() => setBrush(null)} aria-label="Erase">⌫</button>
          </div>
          <p className="muted small">
            Tap a square to place the selected piece (tap again to remove). Drag pieces to move them, or off the board to delete.
            {props.confidences && ' Squares outlined in orange were hard to read.'}
            {props.report && (
              <> <a href={misreadHref() ?? undefined} target="_blank" rel="noreferrer">Report this misread</a> so the reader can improve.</>
            )}
          </p>
          <div className="toolbar">
            <button onClick={() => { setPlacement(flipPlacement(placement)); setOrientation(orientation === 'white' ? 'black' : 'white'); resetLine() }} title="The diagram was read upside down">
              ↻ Rotate position 180°
            </button>
            <button onClick={() => { setPlacement('8/8/8/8/8/8/8/8'); resetLine() }}>Clear</button>
            <button
              onClick={() => {
                // Moves played from the edited position don't fit the book's, and the board opens from its side again.
                if (placement !== props.placement || side !== props.sideToMove) resetLine(props.sideToMove)
                setPlacement(props.placement)
                setSide(props.sideToMove)
                setOrientation(props.orientation)
              }}
              disabled={!dirty}
            >
              Undo changes
            </button>
          </div>
          <div className="analysis-foot">
            {props.onDelete && <button className="danger" onClick={props.onDelete}>Remove diagram</button>}
            {props.onSave && (
              <button className="primary" disabled={!dirty || !check.ok} onClick={() => props.onSave?.({ placement, sideToMove: side, orientation })}>
                Save correction
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <EngineBox fen={fen} on={engineOn} lines={lines} depth={depth} onPlay={play}>
            {game?.isGameOver() && <div className="muted">{game.isCheckmate() ? 'Checkmate.' : 'Game over (draw).'}</div>}
          </EngineBox>

          <div className="movelist" aria-label="Moves">
            {moveList.length === 0 ? (
              <span className="muted small">Move pieces on the board to explore. Use ◀ ▶ or the arrow keys to step through.</span>
            ) : (
              moveList.map((m, i) => (
                <span key={i}>
                  {m.label && <span className="move-num">{m.label}</span>}
                  <button className={`move${i + 1 === ply ? ' current' : ''}`} onClick={() => seek(() => i + 1)}>{m.san}</button>
                </span>
              ))
            )}
          </div>

          {bookGame && (
            <div className="game-export">
              <button className="primary" onClick={exportGame} disabled={exported === 'busy'}>
                {exported === 'busy' ? 'Exporting…' : 'Export game to Lichess'}
              </button>
              {exported && exported !== 'busy' && (
                <span className="muted small" role="status">
                  {exported.imported ? 'On Lichess. ' : 'Lichess did not take it from here: its import form has the game filled in. '}
                  <a href={exported.url} target="_blank" rel="noreferrer">{exported.opened ? 'Open again' : 'Open'} ↗</a>
                </span>
              )}
            </div>
          )}

          <div className="fen" title="FEN">
            <input readOnly value={fen} onFocus={(e) => e.currentTarget.select()} aria-label="FEN" />
            <a className="chip" href={lichessUrl} target="_blank" rel="noreferrer">Lichess ↗</a>
          </div>
        </>
      )}
    </div>
  )
}
