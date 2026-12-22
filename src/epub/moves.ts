// Clickable moves in a book's text.
//
// Reads a chapter's text in order, finds move notation ("29 ♖e1", "30...axb4",
// "Nf3", "e2-e4"), and replays it on a board with chess.js. Only moves that are
// legal where they stand become links, so prose that merely looks like a move
// stays plain text.
//
// Main line or note? A run of moves set in bold or in a table, or a paragraph
// that is nearly all moves, is the game itself; a run inside prose is a
// variation, played from the game's position at its move number (or from the
// variation just before it in the same paragraph). A game starts at "1" or, for
// a fragment, from the diagram before it. Each diagram the game passes is a
// checkpoint: the two positions should agree.
//
// Each move is read against the position it stands in (src/chess/san.ts), and a game goes on only from a move
// that was played: a main-line move that can't be played stops its line, is marked in the text and is reported
// (LinkStats.problems) with the reason, instead of being dropped or played from a guessed position.
//
// A file of an EPUB's reading order is not a boundary between games: converters split long chapters into several
// files wherever the size runs out ("part0009_split_000.html", "..._split_001.html"), often in the middle of a game and
// often just before the diagram its text has announced with "(D)". So a chapter's reading leaves a MoveCarry (the
// game still open at its end, the diagram just printed, a move number still waiting for its move), and the next file
// in the reading order goes on from it when its own first main-line moves continue that game.
import { Chess } from 'chess.js'
import type { Diagram } from '../chess/types'
import { toFen } from '../chess/position'
import { playMove, type MoveFailure } from '../chess/san'
import { candidateMoves, playReadings, repairOcrNotation, type Reading } from '../chess/ocr'
import { buildPgn } from '../chess/pgn'
import { cleanNotation, readFigurines } from '../chess/notation'

export interface MoveLink {
  /** Position the line starts from (a game's start, or a diagram). */
  startFen: string
  /** The line's moves in SAN; for the main game this array keeps growing as the text goes on. */
  sans: string[]
  /** How many of `sans` are played once this move is on the board. */
  ply: number
  /** "30...♖xf2" style label. */
  label: string
  main: boolean
  /** The game this move belongs to: its own line for the game's moves, the game a note branches off for a note's
   *  (a line of its own when it branches off none). What "Export game" exports, with gameOf. */
  game: Line
}

/** A diagram whose picture disagrees with the game on a few squares: the game's position. */
export interface DiagramFix {
  id: string
  placement: string
  side: 'w' | 'b'
}

/**
 * A move of a game's main line that could not be played. Reported instead of being dropped silently: the game stops
 * there (the moves after it are not played from a position that may be wrong), and the reader says why.
 */
export interface MoveProblem {
  /** "18.Rad1" as the book numbers it. */
  label: string
  /** The notation as read (piece figurines as letters). */
  token: string
  /** malformed: not readable as a move; illegal / ambiguous: what the position says about it;
   *  no-position: the moves around it could not be tied to a game or a diagram. */
  reason: MoveFailure | 'no-position'
  detail: string
  /** Position the move was tried in, when there was one. */
  fen?: string
  /** The paragraph's text around the move. */
  context: string
}

export interface LinkStats {
  /** Main-line moves that could not be played, with the reason. */
  problems: MoveProblem[]
  fixes: DiagramFix[]
  moves: number
  games: number
  /** Diagrams the main line reached, and how many of them matched the game. */
  checkpoints: number
  matched: number
  /** Where the reading left off, for the next file of the reading order. */
  carry: MoveCarry
  /** This text went on with the game left open by the previous file (its label, "20...♘a5"), or with its last diagram. */
  continued: { from: 'game' | 'diagram'; label: string } | null
  /** Moves linked from a scan's OCR'd notation: how many, and how many of those needed a reading other than the
   *  OCR's own (an "S" read as an 8, a figurine read as another piece). */
  ocr: { linked: number; corrected: number }
}

/** A line of play: the game, or a note branching off it. */
export interface Line {
  startFen: string
  basePly: number
  sans: string[]
  fens: string[] // fens[k] = position at ply basePly + k
  /** A fragment from a diagram: its moves so far, for one more repair if a later move doesn't fit. */
  from?: { diagram: Diagram; toks: MoveTok[]; retried: boolean }
  /** For a note: the game it branches off (through any notes it branches off). */
  root?: Line
}

// A game's notes (the lines of its linked note moves) and its printed result, by the game's `sans` array: the one
// identity a game keeps across the files of a book (see MoveCarry).
const NOTES = new WeakMap<string[], Set<string[]>>()
const RESULTS = new WeakMap<string[], string>()

/** A game as the book gives it, for export: its moves, the lines of its notes (each a whole line from `startFen`,
 *  sharing the game's moves up to where it branches off), and its result when one was printed. */
export interface BookGame {
  startFen: string
  sans: string[]
  notes: string[][]
  result?: string
}

/** The whole game a linked move belongs to (main line, notes and result), never only the moves after it. */
export function gameOf(link: MoveLink): BookGame {
  const g = link.game
  return { startFen: g.startFen, sans: g.sans.slice(), notes: [...(NOTES.get(g.sans) ?? [])].map((l) => l.slice()), result: RESULTS.get(g.sans) }
}

/** The game a linked move belongs to as PGN (its notes as variations), with its main line's length; null if it
 *  can't be written (it always replays, being made of played moves). */
export function gamePgn(link: MoveLink): { pgn: string; moves: number } | null {
  const g = gameOf(link)
  try {
    const { pgn, moves } = buildPgn({ startFen: g.startFen, moves: g.sans, variations: g.notes, result: g.result })
    return { pgn, moves }
  } catch {
    return null
  }
}

/**
 * Where a text's reading left off, handed to the next file of the book's reading order (see linkMoves). The game's
 * `sans` array is shared with the links already made, so moves on both sides of a file boundary are one game on the
 * board. Treat it as opaque.
 */
export interface MoveCarry {
  /** The game still open at the end (no result printed since its last move), and its length there. */
  game: Line | null
  plies: number
  /** The last diagram, when no main-line move has come after it yet. */
  diagram: Diagram | null
  /** A move number read with no move after it yet ("20" at the end of a file, "20 ..." before a diagram). */
  pending: number | null
  /** The game's ply a "(D)" mark stands at, when its diagram hasn't been printed yet. */
  mark: number | null
}
const NO_CARRY: MoveCarry = { game: null, plies: 0, diagram: null, pending: null, mark: null }
/** Whether a carry holds anything for the next file. */
export const carries = (c: MoveCarry | undefined) => !!c && (!!c.game || !!c.diagram || c.pending !== null)

/** A game's heading after its number: "Name – Name" (players), within one line. Names have no
 *  digits, and start with a capital then a small letter or a dot, so a move ("Qf6+! Ke8 36.e6") isn't one. */
const SOLUTION_HEAD = /^\s*[A-ZÀ-Ý][a-zà-ÿ.'’][^\n–—\d]{0,60}?\s[–—-]\s*[A-ZÀ-Ý]/u
const DIAGRAM = '\u0001'
const BLOCK = /^(p|div|li|h[1-6]|tr|table|blockquote|section|dd|dt|figure|figcaption|pre)$/

// One alternation, tried left to right at each position.
const TOKEN = new RegExp(
  [
    '(1[-–]0|0[-–]1|½[-–]½|1\\/2[-–]1\\/2)', // 1 result
    '([KQRBNP]?[a-h][1-8][-x:][a-h][1-8](?:=?[QRBN])?|O-O(?:-O)?|0-0(?:-0)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[KQRBN]\\([a-h]?[1-8]?\\)x?[a-h][1-8]|P?[a-h](?:x[a-h])?[1-8](?:=?[QRBN]|\\/[QRBN]|\\([QRBN]\\))?|(?<=\\d\\s?(?:\\.{1,3}|…)\\s{0,2})[a-h] [1-8])(?![a-z0-9])', // 2 move ("13. a 4": a typo'd pawn move, only right after a number)
    '(?<![\\d.])(\\d{1,4})(?!\\d)\\s*(\\.\\s?\\.(?:\\s?\\.)?|…|\\.)?', // 3 number, 4 dots ("12..♗xf3" is Black's move too)
    '(\\.\\.\\.|…|(?<=\\d\\.?\\s{0,2})[-–—](?=\\s*,))', // 5 black-to-move placeholder ("12...", "12. -, ♔f8")
    `(${DIAGRAM})`, // 6 diagram
    '([+#!?=∓±⩲⩱∞²³µ÷–\\uF0FC]+|e\\.\\s?p\\.|\\(D\\)|\\(\\d{1,2}[.:]\\d{2}\\)|[.,;:])', // 7 marks, clock times like (1.59), punctuation: the run goes on
    '([A-Za-z\\u00C0-\\u024F]+|[()\\[\\]{}]|\\S)', // 8 anything else: prose ends a run
  ].join('|'),
  'gu',
)

interface MoveTok {
  /** Part of a run of unnumbered moves (plies counted from 0 until placed). */
  floating?: boolean
  start: number
  end: number
  ply: number
  numbered?: boolean
  san: string
  styled: boolean
  block: Element | null
  /** A scan's OCR'd notation: what it can be (see src/chess/ocr.ts), and the word as printed. */
  readings?: Reading[]
  printed?: string
}
interface Run {
  moves: MoveTok[]
  block: Element | null
  /** Moves printed without a number ("if ♗xe6 ♖xe6"): plies counted from 0 until placed. */
  floating?: boolean
}
type Event = { kind: 'run'; run: Run } | { kind: 'diagram'; el: Element; solution?: boolean; mark?: MoveTok | number | null } | { kind: 'result'; block: Element | null; styled: boolean; text: string } | { kind: 'open' } | { kind: 'close' } | { kind: 'block' }

/**
 * Highlights the move the board shows: the span(s) of `line` (a link's `sans`) at `ply`, or none for null or 0.
 * A move printed twice in one line's text goes to the copy nearest the one highlighted before.
 * Keeps it in the middle of the reading area (see centerMove). Returns it, and whether the board stepped one move
 * from the move highlighted before, so a caller whose text isn't all on the page yet (a PDF's layers are attached
 * near the screen only) can bring its page into view the same way.
 */
export function highlightMove(
  roots: Element | Element[] | null | undefined,
  links: WeakMap<Element, MoveLink>,
  line: string[],
  ply: number | null,
): { el: HTMLElement; step: boolean } | null {
  if (!roots) return null
  const all = (Array.isArray(roots) ? roots : [roots]).filter(Boolean).flatMap((r) => Array.from(r.querySelectorAll<HTMLElement>('span.mv')))
  const before = all.findIndex((x) => x.classList.contains('current'))
  let best: MoveLink | null = null
  let bestAt = -1
  for (let i = 0; ply && i < all.length; i++) {
    const l = links.get(all[i])
    if (l?.sans !== line || l.ply !== ply) continue
    if (!best || (before >= 0 && Math.abs(i - before) < Math.abs(bestAt - before))) { best = l; bestAt = i }
  }
  all.forEach((x) => x.classList.toggle('current', !!best && links.get(x) === best))
  if (!best) return null
  const el = all[bestAt]
  const prev = before >= 0 ? links.get(all[before]) : undefined
  const step = prev?.sans === line && Math.abs(prev.ply - best.ply) === 1
  if (el.isConnected) centerMove(el, step)
  return { el, step }
}

/**
 * Scrolls the reading area (the move's nearest scrolling ancestor, and nothing else on the page) so the move sits
 * in its middle. A move already on the middle line doesn't scroll, so steps along one line keep the text still.
 * A step of one move glides, however far its text is (onto the next page, past a diagram); any other move glides when
 * it's within a screen and goes there at once otherwise (the start or end of a long game).
 */
export function centerMove(el: HTMLElement, step = false) {
  let box = el.parentElement
  while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement
  if (!box) return
  const r = drawnBox(el)
  if (!r) return
  const b = box.getBoundingClientRect()
  const off = r.top + r.height / 2 - (b.top + b.height / 2)
  if (Math.abs(off) <= Math.max(r.height, 12)) return
  box.scrollTo({ top: box.scrollTop + off, behavior: step || Math.abs(off) <= b.height ? 'smooth' : 'auto' })
}

/** Where a move is drawn: the box around it and its pieces. A span lifted around a PDF's placed pieces of text has
 *  no box of its own (it sits at its line's corner, often far from the move), so only boxes with a size count. */
function drawnBox(el: HTMLElement): { top: number; height: number } | null {
  let top = Infinity
  let bottom = -Infinity
  for (const x of [el, ...Array.from(el.querySelectorAll('*'))]) {
    const r = x.getBoundingClientRect()
    if (!r.width || !r.height) continue
    top = Math.min(top, r.top)
    bottom = Math.max(bottom, r.bottom)
  }
  return top < bottom ? { top, height: bottom - top } : null
}

/** Lists the main-line moves that could not be played in the console, for whoever is checking a book. */
export function reportProblems(problems: MoveProblem[]) {
  if (!problems.length) return
  console.groupCollapsed(`Moves: ${problems.length} main-line move(s) could not be played`)
  for (const p of problems) console.info(`${p.label} (${p.reason}): ${p.detail}${p.fen ? ` | position ${p.fen}` : ''} | "${p.context}"`)
  console.groupEnd()
}

/** Undoes linkMoves (before linking again). */
export function unlinkMoves(root: Element | Element[]) {
  for (const r of Array.isArray(root) ? root : [root]) {
    r.querySelectorAll('span.mv, span.mv-bad').forEach((s) => s.replaceWith(...Array.from(s.childNodes)))
    r.normalize()
  }
}

/**
 * Finds and links the moves in one chapter (or in a PDF's pages, read as one text).
 * @param diagramFor the diagram read from a picture (for fragments and checkpoints)
 */
export function linkMoves(
  root: Element | Element[],
  diagramFor: (fig: Element) => Diagram | undefined,
  links: WeakMap<Element, MoveLink>,
  /** Where the previous file of the reading order left off (its LinkStats.carry). */
  from: MoveCarry = NO_CARRY,
): LinkStats {
  // 1. The chapter's text as one string, with a map back to the text nodes.
  let text = ''
  const pieces: { node: Text; start: number }[] = []
  const figs: Element[] = []
  let lastBlock: Element | null = null
  let lastCell: Element | null = null
  const roots = Array.isArray(root) ? root : [root]
  const rootSet = new Set<Element>(roots)
  // The parts of the text that come from a scan's OCR (a PDF page's layer marked so by its builder).
  const ocrSpans: [number, number][] = []
  const blockOf = (n: Node) => {
    let e = n.parentElement
    for (; e && !rootSet.has(e); e = e.parentElement) if (BLOCK.test(e.localName)) return e
    return e
  }
  for (const r of roots) {
    const ocrFrom = (r as HTMLElement).dataset?.ocr ? text.length : -1
    const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) =>
        n instanceof Element && (n.classList.contains('epub-fig') || n.localName === 'br')
          ? NodeFilter.FILTER_ACCEPT
          : n instanceof Element
            ? NodeFilter.FILTER_SKIP
            : NodeFilter.FILTER_ACCEPT,
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      // A line break inside a paragraph separates what's on either side ("6. Bd3 Bxd3<br>7. Qxd3"), like a space.
      if (n instanceof Element && n.localName === 'br') {
        text += ' '
        continue
      }
      if (n instanceof Element) {
        // A picture (the text inside it, if any, is skipped below).
        text += `\n${DIAGRAM}\n`
        figs.push(n)
        continue
      }
      // (Nor the text printed inside a board: see placeDiagrams.)
      if (n.parentElement?.closest('.epub-fig, [data-board]')) continue
      const b = blockOf(n)
      if (b !== lastBlock) {
        text += '\n'
        lastBlock = b
      }
      // Table cells written with nothing between them ("<td>1</td><td>e4</td>") are apart, like a line break.
      const cell = n.parentElement?.closest('td, th') ?? null
      if (cell !== lastCell) {
        if (!/\s$/.test(text)) text += ' '
        lastCell = cell
      }
      pieces.push({ node: n as Text, start: text.length })
      // A footnote marker ("58 ♕f8+<sup>7</sup> ♔f6") is no move number: read as blank space.
      if (n.parentElement?.closest('sup') && /^\s*[\d*]+\s*$/.test(n.textContent ?? '')) {
        text += ' '.repeat(n.textContent!.length)
        continue
      }
      text += readFigurines(n.textContent ?? '')
    }
    if (ocrFrom >= 0) ocrSpans.push([ocrFrom, text.length])
  }

  const nodeAt = (i: number) => {
    let lo = 0
    let hi = pieces.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (pieces[mid].start <= i) lo = mid
      else hi = mid - 1
    }
    return pieces[lo]
  }
  const styledAt = (i: number) => {
    const p = nodeAt(i)
    return !!p?.node.parentElement?.closest('b, strong, td, th')
  }

  // A scan's notation, as its OCR misread it ("tlJc3", "'ifxd5", "1 1 .", "dS"): each word that can be read as a move
  // is rewritten to its likeliest reading (same length), and keeps all its readings for the position to choose from.
  const printed = text
  const ocrReadings = new Map<number, Reading[]>()
  const ocrStarts = new Map<number, number>()
  if (ocrSpans.length) {
    // (Joined once: the repaired spans keep their lengths, so the offsets stay the page text's.)
    const parts: string[] = []
    let at = 0
    for (const [a, b] of ocrSpans) {
      const r = repairOcrNotation(text.slice(a, b), (i) => styledAt(a + i))
      parts.push(text.slice(at, a), r.text)
      at = b
      for (const [k, v] of r.readings) ocrReadings.set(a + k, v)
      for (const [k, v] of r.starts) ocrStarts.set(a + k, a + v)
    }
    text = parts.join('') + text.slice(at)
  }

  // Figurine fonts, misprints and other quirks of book notation (src/chess/notation.ts).
  text = cleanNotation(text)

  const inTable = (t: MoveTok) => !!nodeAt(t.start)?.node.parentElement?.closest('td, th')

  // Diagrams numbered in the book (puzzle books), for solutions printed elsewhere.
  const byNumber = new Map<string, Element>()
  for (const f of figs) {
    const num = (f as HTMLElement).dataset.num
    if (num && !byNumber.has(num)) byNumber.set(num, f)
  }

  // 2. Tokens into runs of consecutive moves.
  let events: Event[] = []
  let run: Run | null = null
  let lastNumbered: MoveTok | undefined
  // A move number at the very end of the previous file still waits for its move.
  let pending: number | null = from.pending
  let figIndex = 0
  // "axb5 (D)": the diagram printed next shows the position after that move, wherever the picture is placed (books
  // put it after the paragraph or table, a move or two later, or at the top of the next file).
  let mark: MoveTok | number | null = from.mark
  const close = () => {
    if (run?.moves.length) {
      events.push({ kind: 'run', run })
      if (!run.floating) lastNumbered = run.moves.at(-1)
    }
    run = null
  }
  let prevEnd = 0
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index!
    // A new paragraph closes any bracket left open in the last one.
    const newBlock = text.slice(prevEnd, i).includes('\n')
    if (newBlock) {
      // Keep a numbered continuation separate from prose that offers another move at the end of the score.
      const previous = run as Run | null
      if (m[3] && previous && !previous.floating && lastNumbered && previous.moves.at(-1)?.ply === lastNumbered.ply &&
          mostlyMoves(lastNumbered.block) && !mostlyMoves(previous.block) && mostlyMoves(blockOf(nodeAt(i).node))) close()
      events.push({ kind: 'block' })
    }
    prevEnd = i + m[0].length
    if (m[1]) {
      close()
      lastNumbered = undefined
      pending = null
      const at = nodeAt(i)
      events.push({ kind: 'result', block: at ? blockOf(at.node) : null, styled: styledAt(i), text: m[1] })
    } else if (m[2]) {
      const last: MoveTok | undefined = (run as Run | null)?.moves.at(-1)
      let ply: number | null = pending ?? (last ? last.ply + 1 : null)
      const numbered = pending !== null
      pending = null
      let floating = false
      if (ply === null) {
        close()
        // Unnumbered moves in prose: placed later where they fit the game (the next move, or instead of the last one).
        floating = true
      }
      // A note that ends where the game resumes ("...9 ♗c2!?" then the game's "9 ... ♖h7"):
      // a change of style starts a new run.
      const here = nodeAt(i) ? blockOf(nodeAt(i).node) : null
      const styled = styledAt(i)
      // A plain move right after the bold game ("8. bxc3 ♘d7 cxd5 at once is better") is a note, not the game going on.
      if (last && !numbered && !last.floating && last.styled !== styled) {
        close()
        floating = true
        ply = 0
      } else if (last && (ply !== last.ply + 1 || last.styled !== styled)) close()
      const r: Run = run ?? (run = { moves: [], block: here, floating })
      const end = i + m[2].length
      const readings = ocrReadings.get(end)
      const start = readings ? (ocrStarts.get(i) ?? i) : i
      r.moves.push({ start, end, ply: ply ?? 0, numbered, san: m[2].replace(' ', ''), styled, block: here, floating: r.floating, readings, printed: readings ? printed.slice(start, end) : undefined })
    } else if (m[3]) {
      const n = Number(m[3])
      if (n < 1) continue
      // "43. José Raúl Capablanca – Jacques Mieses": the solution to the diagram numbered 43.
      const numbered = m[4] === '.' ? byNumber.get(m[3]) : undefined
      if (numbered && SOLUTION_HEAD.test(text.slice(i + m[0].length, i + m[0].length + 90))) {
        close()
        pending = null
        events.push({ kind: 'diagram', el: numbered, solution: true })
        continue
      }
      const dots = m[4]?.replace(/\s/g, '')
      pending = (n - 1) * 2 + (dots === '...' || dots === '..' || dots === '…' ? 1 : 0)
    } else if (m[5]) {
      if (pending !== null && pending % 2 === 0) pending++
    } else if (m[6]) {
      // A picture between a move number and its move ("20 ... [diagram] ♘a5") doesn't cancel the number.
      close()
      events.push({ kind: 'diagram', el: figs[figIndex++], mark })
      mark = null
    } else if (m[7]) {
      // Annotations and punctuation keep the run going.
      if (m[7] === '(D)') mark = (run as Run | null)?.moves.at(-1) ?? null
    } else {
      close()
      pending = null
      // Brackets nest variations: "50 ♕h8+ ♔f5 (50...♔e7 51 ♕h4+) 51 ♕h7+".
      if (m[8] === '(' || m[8] === '[') events.push({ kind: 'open' })
      else if (m[8] === ')' || m[8] === ']') events.push({ kind: 'close' })
    }
  }
  close()

  // 3. Replay the runs.
  const stats: LinkStats = { problems: [], fixes: [], moves: 0, games: 0, checkpoints: 0, matched: 0, carry: NO_CARRY, continued: null, ocr: { linked: 0, corrected: 0 } }
  // The moves played on a game's main line (a "(D)" after one of them marks its diagram's position).
  const mainToks = new Set<MoveTok>()
  const wraps: { tok: MoveTok; link: MoveLink }[] = []
  let game: Line | null = null
  let lastDiagram: Diagram | null = null
  // The boards printed since the last main-line move (lastDiagram is the one the moves after them go from).
  let freshList: Diagram[] = []
  // A diagram printed after the game's last move: a following run that doesn't continue the game may start a new fragment from it.
  let freshDiagram = false
  // The next run is the solution to a numbered diagram: the main line, whatever its style.
  let solution = false
  // The game a result just ended, in case the book plays on after it.
  let ended: Line | null = null
  let notes: { line: Line; block: Element | null }[] = []

  const label = (t: MoveTok, san: string) => `${Math.floor(t.ply / 2) + 1}${t.ply % 2 ? '...' : '.'}${san}`
  // Why the last move `play` refused was refused, and in which position; and for each move a line stopped at,
  // that reason (for the problems report).
  let refused: { reason: MoveFailure; detail: string; fen: string } | null = null
  const failed = new Map<MoveTok, { reason: MoveFailure; detail: string; fen: string }>()
  // Moves read from a scan's OCR whose reading played was other than the OCR's own.
  const reread = new Set<MoveTok>()
  /**
   * Plays one move; null if no legal move fits it. playMove matches the notation against the position's
   * legal moves, so a disambiguation like "Rad1" picks the rook it names. With `fuzzy`, a move the book got
   * slightly wrong (a typo like "Ne3" where only Nc3 is possible) is accepted when exactly one legal move is
   * that close to it. A move read from a scan's OCR is played from its readings: the one the position allows.
   */
  const play = (chess: Chess, t: MoveTok, fuzzy = false, explain = false): string | null => {
    // Only the main line's failures are reported (extend); probing (playable) needn't know why a move failed.
    const r = t.readings ? playReadings(chess, t.readings, { fuzzy, explain }) : playMove(chess, t.san, { fuzzy, explain })
    if (!r.ok) {
      refused = { reason: r.reason, detail: r.detail, fen: chess.fen() }
      return null
    }
    // (The last play counts: a probe from another position may have needed a different reading.)
    if (t.readings && r.corrected) reread.add(t)
    else reread.delete(t)
    return r.san
  }
  /**
   * A main-line move read from a scan that its position doesn't settle (two readings legal, or none of them): the
   * moves printed after it decide. Of every move it can mean (any piece to its square, when its readings are all
   * illegal), the one after which the next moves (at least two, up to six) all play is the book's; if no move or
   * more than one does, nothing is played.
   */
  const recover = (chess: Chess, t: MoveTok, next: MoveTok[]): string | null => {
    const seen = refused
    const after = next.slice(0, 6)
    if (!t.readings || after.length < 2) return null
    const fits = candidateMoves(chess, t.readings, true).filter((c) => {
      const g = new Chess(chess.fen())
      g.move(c)
      return playable(g.fen(), after) === after.length
    })
    refused = seen
    if (fits.length !== 1) return null
    const san = chess.move(fits[0]).san
    reread.add(t)
    return san
  }
  /** Plays a run's moves onto `line` from ply `from`; returns how many were legal. `ahead`: the main line's moves
   *  printed after these (to read a scanned move by the moves that follow it). */
  const extend = (line: Line, moves: MoveTok[], main: boolean, ahead: MoveTok[] = []) => {
    const at = moves[0].ply - line.basePly
    const chess = new Chess(line.fens[at])
    let n = 0
    for (const [k, t] of moves.entries()) {
      // Typos are forgiven on the main line only: a note's base line is itself a guess, and a guessed correction on
      // top of it would link a move the book never meant ("17. ♘e6" in prose read as Ne3 on some other line).
      // Nor is a line's first move from a diagram ever a guess: the diagram itself might not be the position.
      let san = play(chess, t, main && (line.sans.length > 0 || line.startFen === start), main)
      if (!san && main) san = recover(chess, t, [...moves.slice(k + 1), ...ahead])
      if (!san) {
        // The line stops here: the moves after this one are never played from a position that may be wrong.
        if (main && refused) failed.set(t, refused)
        break
      }
      line.sans[t.ply - line.basePly] = san
      line.fens[t.ply - line.basePly + 1] = chess.fen()
      line.sans.length = t.ply - line.basePly + 1
      line.fens.length = line.sans.length + 1
      wraps.push({ tok: t, link: { startFen: line.startFen, sans: line.sans, ply: line.sans.length, label: label(t, san), main, game: line.root ?? line } })
      if (main) mainToks.add(t)
      n++
    }
    return n
  }
  const fenFor = (placement: string, side: 'w' | 'b', ply: number) =>
    toFen(placement, side).replace(/ \d+ \d+$/, ` 0 ${Math.floor(ply / 2) + 1}`)
  /** How many of `moves` are legal in a row from `fen` (up to `limit`). */
  const playable = (fen: string, moves: MoveTok[], limit = moves.length) => {
    let chess: Chess
    try {
      chess = new Chess(fen)
    } catch {
      return -1
    }
    let n = 0
    for (const t of moves.slice(0, limit)) {
      if (!play(chess, t)) break
      n++
    }
    return n
  }
  /**
   * A game fragment starting from a diagram. When the moves stop being legal
   * part-way, the picture was probably misread: try small repairs (a piece's
   * colour, a piece that isn't there, a square read as something else) on the
   * squares the recognizer was unsure of, and keep the one that lets the whole
   * fragment be played. A square it read clearly is never changed: moves that
   * don't fit a clear picture belong to some other position (a later note, the
   * next game), and the picture is not rewritten to suit them.
   */
  const fromDiagram = (d: Diagram, ply: number, moves: MoveTok[], repair = true): Line | null => {
    const side = ply % 2 ? 'b' : 'w'
    if (d.sideToMove !== side && d.sideSource !== 'default' && d.sideSource !== 'check') {
      // The book's side-to-move marker says whose move it is, yet a note may ask "if it had been Black's move, 1...b6":
      // that line is still played from the picture, as printed (never repaired to fit, nor changing whose move it is).
      if (d.sideSource !== 'marker') return null
      repair = false
    }
    let placement = d.placement
    let best = playable(fenFor(placement, side, ply), moves)
    if (best < moves.length && !d.corrected && repair) {
      const cells = expand(placement)
      // The squares the recognizer was unsure of, least sure first (at most 10, to keep the search small).
      const doubtful = Array.from({ length: 64 }, (_, k) => k)
        .filter((k) => squareConfidence(d, k) < DOUBTFUL)
        .sort((x, y) => squareConfidence(d, x) - squareConfidence(d, y))
        .slice(0, 10)
      for (let round = 0; round < 3 && best < moves.length; round++) {
        let bestCells: string[] | null = null
        let bestScore = Math.max(0, best)
        const tryCells = (c: string[]) => {
          const score = playable(fenFor(collapse(c), side, ply), moves)
          if (score > bestScore) {
            bestScore = score
            bestCells = c.slice()
          }
        }
        // Simplest repairs first (a colour swap, a piece removed); on a tie the earlier one stays.
        for (const pass of [0, 1]) {
          for (let k = 0; k < 64; k++) {
            const was = cells[k]
            const options = !doubtful.includes(k)
              ? []
              : pass === 0
                ? was === '.' ? [] : [was === was.toUpperCase() ? was.toLowerCase() : was.toUpperCase(), '.']
                : [...'KQRBNPkqrbnp.']
            for (const o of options) {
              if (o === was) continue
              cells[k] = o
              tryCells(cells)
            }
            cells[k] = was
          }
        }
        if (!bestCells) break
        const next = collapse(bestCells)
        const full = playable(fenFor(next, side, ply), moves)
        if (full <= best) break
        cells.splice(0, 64, ...(bestCells as string[]))
        placement = next
        best = full
      }
      // Keep a repair only when it explains the fragment well.
      if (placement !== d.placement && (best === moves.length || best >= 12)) stats.fixes.push({ id: d.id, placement, side })
      else {
        placement = d.placement
        best = playable(fenFor(placement, side, ply), moves)
      }
    }
    if (best <= 0) return null
    const fen = fenFor(placement, side, ply)
    return { startFen: fen, basePly: ply, sans: [], fens: [fen], from: { diagram: d, toks: [], retried: false } }
  }
  const start = new Chess().fen()

  /**
   * Gives unnumbered moves their plies: the game's next move, or an alternative to its
   * last one, when every move is legal there. A lone pawn move ("the pawn on e6") is
   * too likely to be a square named in prose, so a single move needs a piece or a capture.
   * Returns the line they were placed on. A note from an earlier paragraph comes after the game.
   */
  const placeFloating = (r: Run): Line | null => {
    if (r.moves.length === 1 && !/^[KQRBN]|x|^O-O|^0-0/.test(r.moves[0].san)) return null
    const near = lastLine && (lastLine === game || notes.some((nb) => nb.line === lastLine && nb.block === r.block))
    for (const base of near ? [lastLine, game] : [game, lastLine]) {
      if (!base) continue
      const end = base.basePly + base.sans.length
      for (const k of [end, end - 1]) {
        if (k < base.basePly) continue
        if (playable(base.fens[k - base.basePly], r.moves) === r.moves.length) {
          r.moves.forEach((t, j) => (t.ply = k + j))
          // In the game's own style and at its next move, it is the game going on ("12. O-O K R O-O").
          if (base === game && k === end && r.moves.every((t) => t.styled)) r.floating = false
          return base
        }
      }
    }
    return null
  }

  // Moves that fit nowhere yet, and the game they will be tried on when it has been read.
  let orphans: Run[] = []
  // Notes placed on the game after its last main-line move, with the game they were placed on. Prose between two
  // games may be about either: what it quotes of the next game is moved to that game once it has been read.
  let gap: { run: Run; old: Line }[] = []
  const gapLines = new Set<Line>()
  type Waiting = { runs: Run[]; game: Line; gap: { run: Run; old: Line }[] }
  let waiting: Waiting | null = null
  /**
   * Moves the notes between two games that repeat the second game's moves ("Our next game... the point of 3. Nc3")
   * to it. A note goes only if its first move is the new game's move at that ply and not the old game's, and all of it
   * plays there; a note in the same paragraph that went on from a moved one goes with it.
   */
  const moveQuotes = (w: Waiting) => {
    let prev: { line: Line; block: Element | null } | null = null
    for (const { run: r, old } of w.gap) {
      const p = r.moves[0].ply
      const g = w.game
      let base: Line | null = null
      if (prev && prev.block === r.block && p >= prev.line.basePly && p <= prev.line.basePly + prev.line.sans.length) base = prev.line
      else if (p >= g.basePly && p < g.basePly + g.sans.length) {
        const own = g.sans[p - g.basePly]
        if (play(new Chess(g.fens[p - g.basePly]), r.moves[0]) === own && old.sans[p - old.basePly] !== own) base = g
      }
      if (!base || playable(base.fens[p - base.basePly], r.moves) !== r.moves.length) {
        prev = null
        continue
      }
      const toks = new Set(r.moves)
      for (let k = wraps.length - 1; k >= 0; k--) if (toks.has(wraps[k].tok)) wraps.splice(k, 1)
      const line: Line = { startFen: base.startFen, basePly: base.basePly, sans: base.sans.slice(0, p - base.basePly), fens: base.fens.slice(0, p - base.basePly + 1), root: base.root ?? base }
      extend(line, r.moves, false)
      prev = { line, block: r.block }
    }
  }
  const retryOrphans = (w: Waiting) => {
    moveQuotes(w)
    // "14…♘xe4 fails to 15. ♖xe4": a run in the same paragraph may go on from the one before.
    let prev: { line: Line; block: Element | null } | null = null
    for (const r of w.runs) {
      const p = r.moves[0].ply
      const bases = prev && prev.block === r.block ? [prev.line, w.game] : [w.game]
      for (const g of bases) {
        if (p < g.basePly || p > g.basePly + g.sans.length) continue
        const line: Line = { startFen: g.startFen, basePly: g.basePly, sans: g.sans.slice(0, p - g.basePly), fens: g.fens.slice(0, p - g.basePly + 1), root: g.root ?? g }
        if (extend(line, r.moves, false)) {
          prev = { line, block: r.block }
          break
        }
      }
    }
  }

  const chapterStyled = events.some((e) => e.kind === 'run' && e.run.moves.some((t) => t.styled))
  // The line the last run was played on, and the lines open at each bracket.
  let lastLine: Line | null = null
  const stack: (Line | null)[] = []
  // How many notes had been made when each open bracket opened.
  const stackNotes: number[] = []
  let prefer: Line | null = null
  // The ply of the first main-line run after the last diagram: where the diagram's position stands in the game.
  let diagramPly: number | null = null
  // A main-line run after the last diagram could not be played anywhere.
  let diagramMissed = false
  // A diagram can start a fragment only where the moves after it start (or one move later: books often repeat the
  // move that led to the diagram). Starting further on would skip moves that were printed but couldn't be played,
  // and silently go on from a position that isn't the book's.
  const diagramFits = (p: number) => diagramPly === null || p === diagramPly || (!diagramMissed && p > diagramPly && p - diagramPly <= 2)
  // Runs that were read as the main line (bold, a table, a paragraph of moves...): those left unplayed are reported.
  const mainCandidates: Run[] = []
  const styledRun = (r: Run) => r.moves.filter((t) => t.styled).length * 2 >= r.moves.length
  const isPdf = roots.length > 0 && roots.every((r) => r.classList.contains('textLayer'))

  // Some PDFs distinguish the printed score from commentary with standalone, bold move paragraphs.
  // Use that evidence only when the paragraphs give a legal, consecutively numbered game from move 1 to a result.
  // A fragment, a partly readable score or a book whose styles don't distinguish the moves uses normal linking.
  const scoreMoves = new Set<MoveTok>()
  const scoreEnds = new Set<Event>()
  if (isPdf) {
    const scoreBlocks = new Map<Element, boolean>()
    function scoreBlock(block: Element | null) {
      if (!block) return false
      const cached = scoreBlocks.get(block)
      if (cached !== undefined) return cached
      const s = cleanNotation(readFigurines(block.textContent ?? '')).replace(/\([!?]+\)|\bmate\s*$/gi, '')
      const valid = block.querySelector('b, strong') !== null && [...s.matchAll(TOKEN)].every((m) => !m[8])
      scoreBlocks.set(block, valid)
      return valid
    }
    type Result = Extract<Event, { kind: 'result' }>
    type Ending = { result: Result; quote?: MoveTok; after?: Event }
    const paragraphs: (MoveTok[] | Ending)[] = []
    for (const event of events) {
      if (event.kind === 'result' && event.styled && scoreBlock(event.block)) {
        paragraphs.push({ result: event })
      } else if (event.kind === 'run') {
        const first = event.run.moves[0]
        const statement = first.block?.textContent ?? ''
        if (first.numbered && /^\s*(?:the players|they) agreed (?:to )?(?:a )?draw after\s+\d/i.test(statement)) {
          paragraphs.push({ result: { kind: 'result', block: first.block, styled: true, text: '½–½' }, quote: first, after: event })
        }
        for (const t of event.run.moves) {
          if (!scoreBlock(t.block)) continue
          const previous = paragraphs.at(-1)
          if (Array.isArray(previous) && previous[0].block === t.block) previous.push(t)
          else paragraphs.push([t])
        }
      }
    }
    let board: Chess | null = null
    let score: MoveTok[] = []
    let complete = false
    const insertResults = new Map<Event, Result>()
    for (const paragraph of paragraphs) {
      if (!Array.isArray(paragraph)) {
        // A result can also be given in prose that explicitly cites the last move of the game.
        if (paragraph.quote && (!complete || paragraph.quote.ply !== score.length - 1 || paragraph.quote.san !== score.at(-1)?.san)) continue
        if (complete && score.length >= 8) {
          score.forEach((t, ply) => {
            t.ply = ply
            t.floating = false
            scoreMoves.add(t)
          })
          scoreEnds.add(paragraph.result)
          if (paragraph.after) insertResults.set(paragraph.after, paragraph.result)
        }
        board = null
        score = []
        complete = false
        continue
      }
      const anchor = paragraph.findIndex((t) => t.numbered)
      const firstPly = anchor >= 0 ? paragraph[anchor].ply - anchor : paragraph[0].ply
      if (anchor === 0 && firstPly === 0) {
        board = new Chess(start)
        score = []
      }
      complete = false
      if (!board || firstPly !== score.length) continue
      // A standalone line cited by the surrounding prose can still be a variation. A whole paragraph
      // must fit the next numbered ply and replay legally before it can extend the candidate score.
      const trial = new Chess(board.fen())
      if (!paragraph.every((t, k) => t.styled && (!t.numbered || t.ply === firstPly + k) && play(trial, t))) continue
      board = trial
      score.push(...paragraph)
      complete = true
    }
    if (scoreMoves.size) {
      events = events.flatMap((event): Event[] => {
        const result = insertResults.get(event)
        if (event.kind !== 'run' || !event.run.moves.some((t) => scoreMoves.has(t))) return result ? [event, result] : [event]
        const runs: Run[] = []
        for (const t of event.run.moves) {
          const prev = runs.at(-1)
          if (prev && scoreMoves.has(prev.moves[0]) === scoreMoves.has(t)) prev.moves.push(t)
          else runs.push({ block: t.block, moves: [t], floating: t.floating })
        }
        const split: Event[] = runs.map((run) => ({ kind: 'run', run }))
        if (result) split.push(result)
        return split
      })
    }
  }
  /**
   * The main line as printed from event `at` on: this run, then the runs in the same style that go on from it
   * ply by ply, up to a diagram or a result. Used to decide where a game printed from "1." starts.
   */
  const upcoming = (at: number, first: Run, max = 16): MoveTok[] => {
    const seq = [...first.moves]
    for (let j = at + 1; j < events.length && seq.length < max; j++) {
      const e = events[j]
      if (e.kind === 'diagram' || e.kind === 'result') break
      if (e.kind !== 'run' || e.run.floating || styledRun(e.run) !== styledRun(first)) continue
      if (e.run.moves[0].ply === seq[seq.length - 1].ply + 1) seq.push(...e.run.moves)
    }
    return seq.slice(0, max)
  }
  // Index the next standalone score for each run. Bracketed notes cannot be scores, and a diagram or result ends
  // the search so that commentary cannot borrow a score from another position or game.
  const nextScoreAt = new Map<number, number>()
  let awaitingScore: number[] = []
  let bracketDepth = 0
  for (const [at, e] of events.entries()) {
    if (e.kind === 'block') bracketDepth = 0
    else if (e.kind === 'open') bracketDepth++
    else if (e.kind === 'close') bracketDepth = Math.max(0, bracketDepth - 1)
    else if (e.kind === 'diagram' || e.kind === 'result') awaitingScore = []
    else if (e.kind === 'run' && !bracketDepth && !e.run.floating) {
      if ((styledRun(e.run) || !chapterStyled) && mostlyMoves(e.run.block)) {
        for (const pending of awaitingScore) nextScoreAt.set(pending, at)
        awaitingScore = []
      }
      awaitingScore.push(at)
    }
  }
  const scoreAt = (after: number) => {
    const at = nextScoreAt.get(after)
    const event = at === undefined ? undefined : events[at]
    return at !== undefined && event?.kind === 'run' ? { at, moves: event.run.moves } : null
  }
  /** A quote can be followed by a score that starts from the same position with a different legal move. */
  const scoreAfterQuote = (at: number, quote: Run, fen: string): boolean => {
    const score = scoreAt(at)
    const ply = quote.moves[0].ply
    if (!score || score.moves[0].ply !== ply) return false
    // A standalone reply on its own needs a second printed move to confirm it continues the score.
    const next = score.moves.length === 1 ? scoreAt(score.at)?.moves[0] : undefined
    const seq = next?.ply === ply + 1 ? [...score.moves, next] : score.moves
    if (seq.length < 2) return false
    const quotedMove = play(new Chess(fen), quote.moves[0])
    const scoreMove = play(new Chess(fen), seq[0])
    return !!quotedMove && !!scoreMove && quotedMove !== scoreMove && playable(fen, seq) === seq.length
  }
  // Going on from the previous file of the reading order. Its open game is taken up when this text's first main-line
  // moves continue it (the next move, or a repeat of its last ones), or when the result that ends it comes first; any
  // diagram printed before them must be near the game's last positions (it is then a checkpoint, not a new start).
  if (from.diagram) {
    lastDiagram = from.diagram
    freshList = [from.diagram]
    freshDiagram = true
  }
  if (from.game) {
    const g = from.game
    // The game as it stood when that file ended (a relink of this file starts over from there).
    g.sans.length = from.plies
    g.fens.length = from.plies + 1
    const end = g.basePly + from.plies
    let go: string | null = null
    for (const e of events) {
      if (e.kind === 'diagram') {
        const d = diagramFor(e.el)
        if (e.solution || (d && !g.fens.slice(-3).some((f) => squaresApart(f.split(' ')[0], d.placement) <= 4))) break
        continue
      }
      if (e.kind === 'result') {
        if (e.styled || (!chapterStyled && mostlyMoves(e.block))) go = 'its result'
        if (go) break
        continue
      }
      if (e.kind !== 'run' || e.run.floating || !(styledRun(e.run) || (!chapterStyled && mostlyMoves(e.run.block)))) continue
      const t = e.run.moves[0]
      const ok =
        t.ply === end
          ? play(new Chess(g.fens[from.plies]), t, true) !== null
          : t.ply >= g.basePly && t.ply < end && play(new Chess(g.fens[t.ply - g.basePly]), t) === g.sans[t.ply - g.basePly]
      if (ok) go = `${Math.floor(t.ply / 2) + 1}${t.ply % 2 ? '...' : '.'}${text.slice(t.start, t.end)}`
      break
    }
    if (go) {
      // The same sans and fens: the moves linked in the previous file and those linked here are one game.
      game = { ...g, from: undefined }
      lastLine = game
      stats.continued = { from: 'game', label: go }
    }
  }

  let followingScore = false
  let finishedScore: Line | null = null
  const matchedDiagrams = new Set<Element>()
  for (let ei = 0; ei < events.length; ei++) {
    const ev = events[ei]
    if (ev.kind === 'block') {
      stack.length = 0
      stackNotes.length = 0
      continue
    }
    if (ev.kind === 'open') {
      stack.push(lastLine)
      stackNotes.push(notes.length)
      continue
    }
    if (ev.kind === 'close') {
      prefer = stack.pop() ?? null
      stackNotes.pop()
      continue
    }
    if (ev.kind === 'result') {
      // "1-0" inside a note about another game doesn't end this one.
      if (followingScore && !scoreEnds.has(ev)) continue
      if (!ev.styled && (chapterStyled || !mostlyMoves(ev.block))) continue
      stack.length = 0
      stackNotes.length = 0
      prefer = null
      if (game) RESULTS.set(game.sans, ev.text.replace(/[–]/g, '-').replace(/^½-½$/, '1/2-1/2'))
      finishedScore = followingScore ? game : null
      ended = followingScore ? null : game
      followingScore = false
      game = null
      lastDiagram = null
      freshDiagram = false
      continue
    }
    if (ev.kind === 'diagram') {
      const d = diagramFor(ev.el)
      if (!d) continue
      if (ev.solution && !followingScore) {
        // A solution starts a new game from its diagram; the one before has ended.
        game = null
        ended = null
        notes = []
        solution = true
        stack.length = 0 // a bracket left open in the last solution doesn't carry over
        stackNotes.length = 0
      }
      // A board that is no position (no king, two kings: a teaching board, or something taken for a board) is no start
      // for the moves after it: the diagram before it stays the one they start from. (Inside a game it is still a
      // checkpoint, where the game may show a misread king.)
      if (isPosition(d)) {
        if (!freshDiagram) freshList = []
        freshList.push(d)
        lastDiagram = d
        freshDiagram = true
        diagramPly = null
        diagramMissed = false
      }
      if (game) {
        stats.checkpoints++
        // The position the diagram stands at: after its "(D)" move if the game played it, else where the game is.
        const markPly = typeof ev.mark === 'number' ? ev.mark : ev.mark && mainToks.has(ev.mark) ? ev.mark.ply : null
        const k = markPly !== null && markPly + 1 - game.basePly >= 1 && markPly + 1 - game.basePly < game.fens.length ? markPly + 1 - game.basePly : game.fens.length - 1
        const [now, turn] = game.fens[k].split(' ')
        if (now === d.placement || game.fens[game.fens.length - 1].split(' ')[0] === d.placement) {
          stats.matched++
          matchedDiagrams.add(ev.el)
        }
        else if ((game.basePly === 0 ? k >= 4 : k >= 8) && turn === d.sideToMove && !d.corrected && squaresApart(now, d.placement) <= 4 && onlyDoubtfulSquares(d, now)) {
          // A whole game replayed legally from move 1 (or a fragment that has gone on for eight plies from its
          // diagram) is more reliable than a picture's squares the recognizer was unsure of: those are misreads, and are fixed.
          stats.fixes.push({ id: d.id, placement: now, side: turn as 'w' | 'b' })
          stats.matched++
        }
      }
      continue
    }
    const r = ev.run
    const floatBase = r.floating ? placeFloating(r) : null
    if (r.floating && !floatBase) continue
    const p = r.moves[0].ply
    const confirmed = scoreMoves.has(r.moves[0])
    if (confirmed && p === 0) followingScore = true
    const styled = styledRun(r)
    // Without bold or tables anywhere in the chapter, a paragraph of nearly only moves is the game.
    const dense = !chapterStyled && mostlyMoves(r.block)
    // Without any styling (a PDF's text), the game goes on in prose: a run at the game's next move
    // that fits it continues it ("17.♕xg2 ♖g4 pins the queen. 17...♖g4 18.♗xc5").
    const resumes = !chapterStyled && !!game && p === game.basePly + game.sans.length && playable(game.fens[game.fens.length - 1], r.moves) > 0
    // A run from move 1 that plays legally from the start is a new game, even in plain text.
    const startsGame = !chapterStyled && p === 0 && r.moves.length >= 4 && playable(start, r.moves) >= 4
    let mainRun = (styled || dense || solution || resumes || startsGame) && !stack.length && !r.floating
    // A book can bold the pieces in a note's continuation. It can share its first move with the game, then
    // require the note's position for the rest (3...b6 4.Bd3 Bb7, with 3...c5 on the main line).
    // Check both lines as printed before a partial replay or typo correction can change the main line.
    const previousNote = !followingScore && mainRun && !solution && !prefer && !freshDiagram && r.moves.length > 1 &&
      game && lastLine?.root === game && p === game.basePly + game.sans.length &&
      p === lastLine.basePly + lastLine.sans.length &&
      playable(game.fens.at(-1)!, r.moves) < r.moves.length &&
      playable(lastLine.fens.at(-1)!, r.moves) === r.moves.length ? lastLine : null
    if (followingScore) mainRun = confirmed
    else if (previousNote) mainRun = false
    if (!followingScore && mainRun && !solution && !prefer && !freshDiagram && game &&
        p === game.basePly + game.sans.length && !mostlyMoves(r.block) &&
        scoreAfterQuote(ei, r, game.fens.at(-1)!)) mainRun = false
    solution = false
    if (mainRun) {
      mainCandidates.push(r)
      if (diagramPly === null && freshDiagram) diagramPly = p
    }
    if (mainRun) {
      const end = game ? game.basePly + game.sans.length : -1
      let fragment: Line | null = null
      const side = p % 2 ? 'b' : 'w'
      // Boards printed one after another before these moves (the position, then another board or something taken
      // for one): the moves go from the one they play from furthest; on a tie, from the last one printed.
      if (freshDiagram && freshList.length > 1) {
        const seq = upcoming(ei, r)
        let most = -1
        for (const fd of [...freshList].reverse()) {
          const n = playable(fenFor(fd.placement, side, p), seq)
          if (n > most) [most, lastDiagram] = [n, fd]
        }
      }
      // An example that starts over from its first move without printing its board again ("Let us begin anew. 1 Ke2
      // Kd8", "Going back to the original position, if 1 Kh1!") goes back to the diagram its game started from: when
      // every move printed from here plays there, and neither the starting position nor a board just printed plays
      // as far. A run that only repeats the game's own moves is the game, quoted.
      const origin = !confirmed && p <= 1 && !(game && p === end) ? (game ?? ended)?.from?.diagram : undefined
      if (origin) {
        const seq = upcoming(ei, r)
        const g = game ?? ended!
        const quoted = seq.every((t) => t.ply >= g.basePly && t.ply < g.basePly + g.sans.length && play(new Chess(g.fens[t.ply - g.basePly]), t) === g.sans[t.ply - g.basePly])
        const n = playable(fenFor(origin.placement, side, p), seq)
        const other = Math.max(p === 0 ? playable(start, seq) : 0, freshDiagram && lastDiagram && lastDiagram !== origin ? playable(fenFor(lastDiagram.placement, side, p), seq) : 0)
        if (!quoted && n === seq.length && other < n) fragment = fromDiagram(origin, p, r.moves, false)
      }
      // "1." doesn't always mean the starting position: an example printed right after a diagram is numbered
      // from 1 too ("Diagram 42. 1. f3 Bg6 2. Re7"). Both are tried on the main line as printed from here, and the one
      // it plays from further wins. A game from move 1 that plays through from the start keeps the start; otherwise
      // a tie goes to the diagram just printed, so that a move neither allows is reported in the diagram's position.
      // A few legal moves from the start are no game either ("1. g4 ... a5 2. a4, Kf6" under an endgame's diagram):
      // the start must play eight plies to win over the diagram just printed.
      const d = lastDiagram
      if (!confirmed && !fragment && p === 0 && freshDiagram && d && d.placement !== start.split(' ')[0] && (d.sideToMove === 'w' || d.sideSource === 'default' || d.sideSource === 'check')) {
        const seq = upcoming(ei, r)
        const fromStart = playable(start, seq)
        const fen = fenFor(d.placement, 'w', 0)
        const fromDiag = playable(fen, seq)
        // A diagram that plays none of the moves as read isn't repaired to fit them: the text may be about a position
        // other than the picture's ("now remove the pawn from e5: 1. Ke5"), and the picture is not to be rewritten.
        if (fromStart < seq.length && (fromDiag >= fromStart || fromStart < 8)) fragment = fromDiagram(d, 0, r.moves, fromDiag > 0) ?? { startFen: fen, basePly: 0, sans: [], fens: [fen] }
      }
      // A game excerpt can have its diagram at the top of the page, above the preceding game's last moves.
      // Recover it only beneath a new player heading with one unused diagram that fits without repair.
      if (isPdf && !game && !freshDiagram && p > 1 && r.moves[0].numbered && mostlyMoves(r.block)) {
        const page = r.block?.closest('.textLayer')
        let heading: Element | null | undefined = r.block?.previousElementSibling
        for (let i = 0; page && heading && i < 3; i++, heading = heading.previousElementSibling) {
          const names = /^[\p{Lu}][\p{L}.'’ -]+ [–—] [\p{Lu}][\p{L}.'’ -]+$/u.test(heading.textContent?.trim() ?? '')
          if (!names || !heading.querySelector('b, strong')) continue
          const candidates = [...page.querySelectorAll(':scope > .pdf-fig')]
            .filter((fig) => !matchedDiagrams.has(fig) && (fig.compareDocumentPosition(r.block!) & Node.DOCUMENT_POSITION_FOLLOWING))
            .map(diagramFor).filter((diagram) => diagram !== undefined)
          if (candidates.length === 1) fragment = fromDiagram(candidates[0], p, r.moves, false)
          break
        }
      }
      if (fragment) {
        // A new game fragment, from the diagram just before it.
        game = fragment
        ended = null
        notes = []
        stats.games++
      } else if (p === 0) {
        game = { startFen: start, basePly: 0, sans: [], fens: [start] }
        ended = null
        notes = []
        stats.games++
        // Notes printed before this game (an editor's introduction) are tried on it once it is read.
        if (waiting) retryOrphans(waiting)
        waiting = { runs: orphans, game, gap }
        orphans = []
        gap = []
        gapLines.clear()
      } else if (!game && ended && p === ended.basePly + ended.sans.length && playable(ended.fens[ended.fens.length - 1], r.moves) === r.moves.length) {
        // After "1-0" the book plays on, showing how the game would have finished.
        game = ended
        ended = null
      } else if (game && p === end) {
        // The game goes on.
      } else if (freshDiagram && lastDiagram && diagramFits(p) && (fragment = fromDiagram(lastDiagram, p, r.moves))) {
        // A new game fragment, from the diagram just before it.
        game = fragment
        notes = []
        stats.games++
      } else if (game && p < end) {
        // Earlier than where the game is: the text is quoting a past move, or this is a note in bold.
        const same = game.sans[p - game.basePly]
        if (same && play(new Chess(game.fens[p - game.basePly]), r.moves[0]) === same) {
          // A repeat of the game's own moves (after a diagram, say): link them to the game.
          const g: Line = game
          const k = r.moves.findIndex((t) => t.ply >= g.basePly + g.sans.length)
          for (const t of k < 0 ? r.moves : r.moves.slice(0, k)) {
            const idx = t.ply - g.basePly
            if (g.sans[idx] && play(new Chess(g.fens[idx]), t) === g.sans[idx]) {
              wraps.push({ tok: t, link: { startFen: g.startFen, sans: g.sans, ply: idx + 1, label: label(t, g.sans[idx]), main: true, game: g } })
            }
          }
          if (k < 0) continue
          r.moves = r.moves.slice(k)
        } else if (p === end - 2 && inTable(r.moves[0]) && playable(game.fens[game.fens.length - 1], r.moves) === r.moves.length) {
          // The score's table numbers a move one too low ("21 ♘d4 ♕b6" then "21 ♖d2!" for 22): a variation is never
          // set in the score's table, so this is the game's next move.
          r.moves.forEach((t, j) => (t.ply = end + j))
        } else {
          mainRun = false
        }
      } else {
        mainRun = false
      }
    }
    // A run in the game's style that doesn't fit the game at all may go on from the note just before it
    // ("16...e5 was impossible because of" then a bold "17. Nxe5!"): it is tried as that note's continuation.
    let continuesNote = false
    if (mainRun && game) {
      const n = extend(game, r.moves, true, upcoming(ei, r, 24).slice(r.moves.length))
      if (!n) {
        if (!game.sans.length) game = null // a fragment whose diagram doesn't fit the moves
        continuesNote = true
      }
    }
    if (mainRun && game && !continuesNote) {
      gap = []
      gapLines.clear()
      lastLine = game
      prefer = null
      const n = game.basePly + game.sans.length - r.moves[0].ply
      const from = game.from
      if (from && r.moves[0].ply === game.basePly + from.toks.length) {
        from.toks.push(...r.moves.slice(0, n))
        // A move that doesn't fit, later in a game played from a diagram: the picture may be
        // misread on a square the first moves didn't touch. Repair it once against every move.
        if (n < r.moves.length && n > 0 && !from.retried && !from.diagram.corrected) {
          from.retried = true
          const all = [...from.toks, ...r.moves.slice(n)]
          const fixed = fromDiagram(from.diagram, game.basePly, all)
          if (fixed && fixed.startFen !== game.startFen && playable(fixed.startFen, all) === all.length) {
            const chess = new Chess(fixed.startFen)
            const sans: string[] = []
            const fens = [fixed.startFen]
            for (const t of from.toks) {
              sans.push(play(chess, t, true)!)
              fens.push(chess.fen())
            }
            for (const w of wraps) if (w.link.sans === game.sans) w.link.startFen = fixed.startFen
            game.startFen = fixed.startFen
            game.sans.splice(0, game.sans.length, ...sans)
            game.fens = fens
            const rest = r.moves.slice(n)
            from.toks.push(...rest.slice(0, extend(game, rest, true)))
          }
        }
      }
      freshDiagram = false
      continue
    }
    // A variation: continue a note in the same paragraph, or branch off the game.
    const candidates: Line[] = []
    const covers = (l: Line) => p >= l.basePly && p <= l.basePly + l.sans.length
    if (previousNote) candidates.push(previousNote)
    if (prefer && covers(prefer)) candidates.push(prefer)
    prefer = null
    if (floatBase && r.floating && covers(floatBase)) candidates.push(floatBase)
    // Notes in the same paragraph, the latest first. Inside brackets, those made inside them come first, then the line
    // the bracket opened on ("4…Bg5 (However, after 5. g3 …)"), then the notes from before it.
    const opened = stack[stack.length - 1]
    const since = stack.length ? Math.min(stackNotes[stackNotes.length - 1], notes.length) : 0
    const near = (from: number, to: number) => {
      for (let k = to - 1; k >= from; k--) if (notes[k].block === r.block && covers(notes[k].line)) candidates.push(notes[k].line)
    }
    near(since, notes.length)
    if (opened && covers(opened)) candidates.push(opened)
    near(0, since)
    if (continuesNote && lastLine && lastLine !== game && p === lastLine.basePly + lastLine.sans.length) candidates.push(lastLine)
    if (game && p >= game.basePly && p <= game.basePly + game.sans.length) candidates.push(game)
    if (!game && finishedScore && covers(finishedScore)) candidates.push(finishedScore)
    let placed = false
    for (const base of candidates) {
      const line: Line = {
        startFen: base.startFen,
        basePly: base.basePly,
        sans: base.sans.slice(0, p - base.basePly),
        fens: base.fens.slice(0, p - base.basePly + 1),
        root: base.root ?? base,
      }
      if (extend(line, r.moves, false)) {
        notes.push({ line, block: r.block })
        if (game && !r.floating && (base === game || gapLines.has(base))) {
          gap.push({ run: r, old: game })
          gapLines.add(line)
        }
        lastLine = line
        placed = true
        break
      }
    }
    // Moves in prose right after a diagram ("Solution: 35.♖d8#"): played from the diagram as it was read.
    if (!placed && freshDiagram && lastDiagram && !stack.length && diagramFits(p)) {
      const line = fromDiagram(lastDiagram, p, r.moves, false)
      if (line && extend(line, r.moves, false)) {
        notes.push({ line, block: r.block })
        lastLine = line
        placed = true
      }
    }
    // A "1." game in plain text, inside a chapter whose games are set in bold: played from the starting position
    // as a note when it fits nowhere else and plays from there ("1. d4 d5 2. c4 e6 3. cxd5 exd5...").
    if (!placed && p === 0 && !r.floating && !stack.length && r.moves.length >= 4 && playable(start, r.moves, 4) === 4) {
      const line: Line = { startFen: start, basePly: 0, sans: [], fens: [start] }
      if (extend(line, r.moves, false)) {
        notes.push({ line, block: r.block })
        lastLine = line
        placed = true
      }
    }
    if (!placed && freshDiagram && mainCandidates[mainCandidates.length - 1] === r) diagramMissed = true
    // (A main-line run that fits nowhere is reported below, not kept to be tried on the next game; nor is a note in
    // brackets, which is about the line it brackets.)
    if (!placed && !r.floating && !continuesNote && mainCandidates.at(-1) !== r && !stack.length) orphans.push(r)
  }
  if (waiting) retryOrphans(waiting)
  if (!stats.continued && from.diagram && game?.from?.diagram === from.diagram && game.sans.length)
    stats.continued = { from: 'diagram', label: wraps.find((w) => w.link.sans === game!.sans)?.link.label ?? '' }
  stats.carry = {
    game,
    plies: game?.sans.length ?? 0,
    diagram: freshDiagram ? lastDiagram : null,
    pending,
    mark: typeof mark === 'number' ? mark : mark && mainToks.has(mark) ? (mark as MoveTok).ply : null,
  }

  // 4. Report the main-line moves that could not be played: the first of each run (the rest of the run, and the
  // game after it, wait on that one). A move is never dropped silently: it is listed with the reason and the
  // position, and marked in the text.
  const linked = new Set(wraps.map((w) => w.tok))
  const bad: { tok: MoveTok; problem: MoveProblem }[] = []
  for (const r of mainCandidates) {
    const t = r.moves.find((x) => !linked.has(x))
    if (!t) continue
    const f = failed.get(t)
    const shown = t.printed ?? text.slice(t.start, t.end)
    const problem: MoveProblem = {
      label: `${Math.floor(t.ply / 2) + 1}${t.ply % 2 ? '...' : '.'}${shown}`,
      token: shown,
      reason: f?.reason ?? 'no-position',
      detail: f?.detail ?? 'no game or diagram position found that these moves can be played from',
      fen: f?.fen,
      context: printed.slice(Math.max(0, t.start - 60), t.end + 60).replace(/\s+/g, ' ').trim(),
    }
    stats.problems.push(problem)
    bad.push({ tok: t, problem })
  }

  // 5. Wrap the linked moves (and mark the unplayable ones), last first so earlier offsets stay valid.
  // (Plain node splitting: live Range objects make large chapters very slow.)
  const marks: { tok: MoveTok; link?: MoveLink; problem?: MoveProblem }[] = [...wraps, ...bad]
  marks.sort((a, b) => b.tok.start - a.tok.start)
  for (const { tok, link, problem } of marks) {
    const a = nodeAt(tok.start)
    const b = nodeAt(tok.end - 1)
    if (!a || !b) continue
    const spans = wrap(a.node, tok.start - a.start, b.node, tok.end - b.start)
    if (!spans.length) continue
    for (const span of spans) {
      if (link) {
        span.className = link.main ? 'mv main' : 'mv'
        links.set(span, link)
        // A move read from a scan: what the scan says, and what it was read as.
        if (tok.printed) span.title = `${link.label.replace(/^[\d.]+/, '')}: read from the scan's "${tok.printed.trim()}"`
      } else if (problem) {
        span.className = 'mv-bad'
        span.title = `Not played (${problem.reason}): ${problem.detail}`
      }
    }
    if (link) stats.moves++
    if (link && link.sans !== link.game.sans) {
      const notes = NOTES.get(link.game.sans) ?? new Set<string[]>()
      NOTES.set(link.game.sans, notes.add(link.sans))
    }
    if (link && tok.readings) {
      stats.ocr.linked++
      if (reread.has(tok)) stats.ocr.corrected++
    }
  }
  return stats
}

/** Wraps the text from (a, aOff) to (b, bOff) in a new span, if it can be done cleanly. */
function wrap(a: Text, aOff: number, b: Text, bOff: number): HTMLSpanElement[] {
  if (bOff < (b.textContent?.length ?? 0)) b.splitText(bOff)
  const first = aOff > 0 ? a.splitText(aOff) : a
  const last = a === b ? first : b
  const lifted = lift(first, last)
  if (lifted || first === last) return lifted ? [lifted] : []
  // A move split over pieces of text that can't share one parent (a PDF's text, where the
  // piece symbol and the square are placed separately): one span around each piece.
  const out: HTMLSpanElement[] = []
  const range = document.createRange()
  range.setStartBefore(first)
  range.setEndAfter(last)
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  walker.currentNode = first
  for (let n: Node | null = first; n; n = walker.nextNode()) {
    nodes.push(n as Text)
    if (n === last) break
  }
  for (const n of nodes) {
    if (!n.textContent) continue
    const span = document.createElement('span')
    n.parentNode!.insertBefore(span, n)
    span.appendChild(n)
    out.push(span)
  }
  return out
}

/** Lifts both ends to siblings under one parent and wraps them: "<span>♗</span>xd5" wraps the
 *  figurine's span with the text after it. Only whole elements are lifted. */
function lift(first: Node, last: Node): HTMLSpanElement | null {
  let x: Node = first
  let y: Node = last
  const empty = (n: Node | null) => !n || (n.nodeType === 3 && !n.textContent)
  while (x.parentNode && !x.parentNode.contains(y)) {
    if (!empty(x.previousSibling)) return null
    x = x.parentNode
  }
  while (y.parentNode !== x.parentNode) {
    if (!y.parentNode || !empty(y.nextSibling)) return null
    y = y.parentNode
  }
  const parent = x.parentNode
  if (!parent) return null
  const span = document.createElement('span')
  parent.insertBefore(span, x)
  for (let n: Node | null = x; n; ) {
    const next: Node | null = n === y ? null : n.nextSibling
    span.appendChild(n)
    n = next
  }
  return span
}

/** Whether a diagram's reading is a position moves can be played from (one king each, no pawn on a back rank). */
function isPosition(d: Diagram): boolean {
  try {
    new Chess(toFen(d.placement, d.sideToMove))
    return true
  } catch {
    return false
  }
}

/** A paragraph that is nearly all moves is a game score even without bold. */
function mostlyMoves(block: Element | null): boolean {
  const words = (block?.textContent ?? '').replace(/(?<!\S)\d{1,4}(?:\.{1,3}|…)/g, '').split(/\s+/)
  return words.filter((w) => /[A-Za-z]{3,}/.test(w) && !/^[KQRBNP♔-♟]?[a-h]?[1-8]?x?[a-h][1-8]/.test(w)).length <= 2
}

function expand(p: string): string[] {
  return [...p.replace(/\d/g, (n) => '.'.repeat(Number(n))).replace(/\//g, '')]
}

function collapse(cells: string[]): string {
  const rows: string[] = []
  for (let r = 0; r < 8; r++) rows.push(cells.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, (m) => String(m.length)))
  return rows.join('/')
}

/** Below this, the recognizer wasn't sure of a square (the readers outline such diagrams as hard to read). */
const DOUBTFUL = 0.7

/**
 * Whether every square on which `placement` differs from the diagram's reading is one the recognizer was unsure of.
 * A game's moves can disagree with a picture the recognizer read clearly: the book skips moves, draws the position
 * a move early, or a note was taken into the game. Then the picture, not the game, shows the diagram.
 */
function onlyDoubtfulSquares(d: Diagram, placement: string): boolean {
  const x = expand(d.placement)
  const y = expand(placement)
  if (x.length !== 64 || y.length !== 64) return false
  for (let k = 0; k < 64; k++) if (x[k] !== y[k] && squareConfidence(d, k) >= DOUBTFUL) return false
  return true
}

/**
 * How sure the recognizer was of cell `k` (in FEN order, a8..h8 first; confidences are kept in A1..H8 order).
 * Without confidences (a position fixed from a game, or saved before they were kept), every square counts as sure.
 */
function squareConfidence(d: Diagram, k: number): number {
  return d.confidences[(7 - Math.floor(k / 8)) * 8 + (k % 8)] ?? 1
}

function squaresApart(a: string, b: string): number {
  const x = expand(a)
  const y = expand(b)
  if (x.length !== 64 || y.length !== 64) return 64
  let n = 0
  for (let i = 0; i < 64; i++) if (x[i] !== y[i]) n++
  return n
}
