// The invisible text over a PDF page: lets the reader select and copy text, and
// gives the move finder something to read. Built once per page as plain DOM
// (detached until the page is on screen), so moves linked in it stay linked.
//
// Positions are fractions of the page and font sizes are multiples of the page
// width (the --pw CSS variable), so one layer fits every zoom level.
import { OPS, Util } from 'pdfjs-dist'
import type { PDFPageProxy, TextContent } from './pdf'
import type { Diagram } from '../chess/types'

interface Item {
  str: string
  left: number
  top: number
  /** The baseline: small marks set on a line (a scan's dots in a font of their own) share it. */
  base: number
  h: number
  w: number
  scale: number
  eol: boolean
  family: string
  /** The font it is set in, and its size: which text is a game's notation (see markNotation). */
  font: string
  /** Characters set in a bold font, of all characters (bold game moves vs plain notes). */
  boldChars: number
  /** Characters that have a weight (not spaces, piece symbols or check marks). */
  letters: number
}

const NEUTRAL = /[\s♔-♟¢£¤¥¦†‡+#!?]/g

const BOLD = /bold|black|heavy|semibold|demi|-bd\b/i

let measureCtx: CanvasRenderingContext2D | null = null
function measure(str: string, family: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')!
  measureCtx.font = `100px ${family}`
  return measureCtx.measureText(str).width
}

/** Characters of a diagram font (boards printed as text use the Private Use Area). */
const PUA = /[-]/g

/** @param text the page's text (bookText(doc).take: the scan reads the same text) */
export async function buildPageText(page: PDFPageProxy, text: Promise<TextContent>): Promise<HTMLDivElement> {
  const vp = page.getViewport({ scale: 1 })
  const content = await text
  const layer = document.createElement('div')
  layer.className = 'textLayer'
  layer.dataset.page = String(page.pageNumber)
  if (!content.items.some((item) => 'str' in item && item.str.trim())) return layer
  // Loads the page's fonts, so their names are known.
  const ops = await page.getOperatorList().catch(() => null)
  const fonts = new Map<string, { bold: boolean; figurine: boolean; name: string }>()
  const fontOf = (fontName: string) => {
    let f = fonts.get(fontName)
    if (f === undefined) {
      let name = ''
      try {
        name = (page.commonObjs.get(fontName) as { name?: string } | undefined)?.name ?? ''
      } catch {
        // not loaded: treat as regular
      }
      name = name.replace(/^[A-Z]{6}\+/, '')
      // Figurine and symbol fonts are often only cut in bold: they say nothing about the text's weight.
      const figurine = /fig|chess|merida|symbol|wingdings|dings/i.test(name)
      f = { bold: BOLD.test(name) && !figurine, figurine, name }
      fonts.set(fontName, f)
    }
    return f
  }
  const items: Item[] = []
  for (const it of content.items) {
    if (!('str' in it) || !it.str) continue
    const str = it.str
    // Boards drawn with a chess diagram font: not text anyone wants to copy or read.
    const pua = str.match(PUA)?.length ?? 0
    if (pua && pua >= str.replace(/\s/g, '').length / 2) continue
    const style = content.styles[it.fontName]
    // Page transform times the item's own: [a b c d e f] in viewport pixels at scale 1.
    const tx = Util.transform(vp.transform, it.transform)
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.1) continue // rotated text (spines, margins)
    const h = Math.hypot(tx[2], tx[3])
    if (h < 1) continue
    const ascent = style?.ascent ? style.ascent : style?.descent ? 1 + style.descent : 0.8
    const top = tx[5] - h * ascent
    // Running heads and page numbers at the very top or bottom.
    if (/^\s*\d{1,4}\s*$/.test(str) && (top < vp.height * 0.08 || top > vp.height * 0.9)) continue
    const w = it.width * Math.abs(vp.transform[0] || vp.transform[3])
    const family = style?.fontFamily ?? 'sans-serif'
    const font = fontOf(it.fontName)
    // A piece set in a figurine font is a letter there ("K" in LaTeX's skak fonts, "Ke5" printed as K then e5 in the
    // text's own font, "BXc6" as BX then c6, "+ K" after a check): no weight of its own either.
    const letters = font.figurine && /^[\sKQRBNPX×x:+#†‡!?=-]+$/.test(str) ? 0 : str.replace(NEUTRAL, '').length
    const bold = font.bold ? letters : 0
    items.push({ str, left: tx[4], top, base: tx[5], h, w, scale: 1, eol: it.hasEOL, family, font: `${font.name || it.fontName}|${h.toFixed(1)}`, boldChars: bold, letters })
  }
  // A piece symbol or check sign has no weight of its own (chess fonts are often bold only):
  // it takes the weight of the text it touches, so "♘" in "♘f3" is as bold as "f3".
  items.forEach((it, k) => {
    if (it.letters) return
    // (A figurine font's glyph sits on its own baseline, often a little lower than the text's.)
    const touching = (o: Item | undefined) => o && Math.abs(o.top - it.top) < it.h * 0.5 && Math.min(Math.abs(o.left - (it.left + it.w)), Math.abs(it.left - (o.left + o.w))) < it.h * 0.3
    const next = items[k + 1]
    const prev = items[k - 1]
    const from = touching(next) && next!.letters ? next : touching(prev) && prev!.letters ? prev : undefined
    if (from && from.boldChars * 2 > from.letters) {
      it.boldChars = 1
      it.letters = 1
    }
  })
  for (const it of items) {
    const measured = it.str.trim() ? measure(it.str, it.family) : 0
    if (measured > 0 && it.w > 0) it.scale = (it.w * 100) / (measured * it.h)
  }

  let par: HTMLDivElement | null = null
  let prev: Item | null = null
  let lineLeft = 0
  let lastSpan: HTMLElement | null = null
  for (const it of items) {
    const sameLine = prev && (Math.abs(it.top - prev.top) < prev.h * 0.5 || Math.abs(it.base - prev.base) < Math.max(it.h, prev.h) * 0.25) && it.left >= prev.left
    if (!sameLine) {
      // A paragraph ends at a larger gap, an indent, a change of size, or a new column; or where a line is set in
      // another font of another size (a game's moves between paragraphs of notes, in scans that name no font bold).
      const gap = prev ? it.top - prev.top : Infinity
      const newPar =
        !prev ||
        gap > prev.h * 1.75 ||
        gap < 0 ||
        it.left > lineLeft + it.h * 0.8 ||
        it.left < lineLeft - it.h * 3 ||
        Math.abs(it.h - prev.h) > prev.h * 0.15 ||
        (it.font !== prev.font && Math.abs(it.h - prev.h) > prev.h * 0.05)
      if (lastSpan && !/[\s-]$/.test(lastSpan.textContent ?? '')) lastSpan.textContent += ' '
      if (newPar || !par) {
        par = document.createElement('div')
        par.dataset.top = String(it.top / vp.height)
        par.dataset.left = String(it.left / vp.width)
        layer.append(par)
      }
      lineLeft = it.left
    }
    // Bold text is a <b>, which the move finder reads as the game's own moves.
    const strong = it.boldChars * 2 > it.letters && it.boldChars > 0
    const span = document.createElement(strong ? 'b' : 'span')
    span.textContent = it.str + (it.eol && !/[\s-]$/.test(it.str) ? ' ' : '')
    span.dataset.f = it.font
    span.style.left = `${(100 * it.left) / vp.width}%`
    span.style.top = `${(100 * it.top) / vp.height}%`
    span.style.fontSize = `calc(var(--pw) * ${(it.h / vp.width).toFixed(5)})`
    // The same font the width was measured in, so the stretch matches the printed text.
    span.style.fontFamily = it.family
    if (Math.abs(it.scale - 1) > 0.01) span.style.transform = `scaleX(${it.scale.toFixed(3)})`
    par!.append(span)
    lastSpan = span
    prev = it
  }
  // A scanned page: its text is what an OCR engine read, figurines and all (see src/chess/ocr.ts).
  if (ops && scanned(ops, vp.width, vp.height)) layer.dataset.ocr = '1'
  return layer
}

/**
 * Whether the page is a scan: a picture drawn over most of it, with text on top (an OCR layer, or Acrobat's
 * ClearScan text drawn in fonts traced from the scan). Follows the drawing's transforms to find each image's size.
 */
function scanned(ops: { fnArray: number[]; argsArray: unknown[] }, width: number, height: number): boolean {
  let ctm = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k]
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm
    else if (fn === OPS.transform) ctm = Util.transform(ctm, ops.argsArray[k] as number[])
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      // An image fills the unit square of its transform.
      if (Math.abs(ctm[0] * ctm[3]) >= width * height * 0.8) return true
    }
  }
  return false
}

/** A word of a game's notation, as an OCR may have read it ("tt:Jf6", "'ifxd5", "0-0", "dS!?"). */
const MOVE_WORD = /^(?:\d{1,3}\.+)?[^\sA-Za-z]{0,3}[A-Za-z:'.@<>[\]!]{0,4}x?[a-h][1-8SsB][!?+#,;.]*$|^[0oO]-[0oO]/
const PROSE_WORD = /[A-Za-z]{3,}/

/**
 * Sets a book's game notation in bold, when the book names no font bold. The move finder reads bold as the game and
 * plain text as notes; a scan's fonts (ClearScan's are named "Fd1037504") say nothing of weight, but the game is still
 * set in its own font: the one whose words are nearly all moves, where the notes' font has moves among many words.
 * Measured over the whole book, so that a page with little on it is judged like the rest.
 */
export function markNotation(layers: HTMLDivElement[]) {
  if (layers.some((l) => l.querySelector('b'))) return
  const count = new Map<string, { moves: number; words: number }>()
  for (const l of layers) {
    for (const s of l.querySelectorAll<HTMLElement>('span[data-f]')) {
      const c = count.get(s.dataset.f!) ?? { moves: 0, words: 0 }
      for (const w of (s.textContent ?? '').split(/\s+/)) {
        if (MOVE_WORD.test(w)) c.moves++
        else if (PROSE_WORD.test(w)) c.words++
      }
      count.set(s.dataset.f!, c)
    }
  }
  const notation = new Set([...count].filter(([, c]) => c.moves >= 12 && c.moves >= (c.moves + c.words) * 0.6).map(([f]) => f))
  for (const l of layers) {
    for (const s of l.querySelectorAll<HTMLElement>('span[data-f]')) {
      if (!notation.has(s.dataset.f!)) continue
      const b = document.createElement('b')
      for (const a of s.attributes) b.setAttribute(a.name, a.value)
      b.append(...s.childNodes)
      s.replaceWith(b)
    }
  }
}

/**
 * Marks where each diagram sits in the page's text, so moves after it can
 * start from it: before the first paragraph that begins below the board's top
 * in the same column.
 */
export function placeDiagrams(layer: HTMLDivElement, diagrams: Diagram[]) {
  layer.querySelectorAll(':scope > .pdf-fig').forEach((x) => x.remove())
  // Text printed inside a board is the board's (a scan's OCR reads the pieces and coordinates as "8 8 tb tb 8 �"):
  // the move finder skips it.
  for (const s of layer.querySelectorAll<HTMLElement>(':scope > div > *')) {
    const x = parseFloat(s.style.left) / 100
    const y = parseFloat(s.style.top) / 100
    // A misdetected diagram can overlap a score that already replays legally from its printed first move.
    const inside = !!layer.dataset.ocr && !s.dataset.checkedOcr && diagrams.some((d) => x > d.rect.x - 0.005 && x < d.rect.x + d.rect.w && y > d.rect.y - 0.005 && y < d.rect.y + d.rect.h - 0.005)
    if (inside) s.dataset.board = '1'
    else delete s.dataset.board
  }
  for (const d of [...diagrams].sort((a, b) => a.rect.y - b.rect.y)) {
    const fig = document.createElement('i')
    fig.className = 'epub-fig pdf-fig'
    fig.dataset.id = d.id
    const pars = Array.from(layer.children) as HTMLElement[]
    const after = pars.find((p) => {
      if (p.classList.contains('pdf-fig')) return false
      const top = Number(p.dataset.top)
      const left = Number(p.dataset.left)
      // Below the board, in its column. (Text in another column to the left starts before the board does.)
      if (top > d.rect.y + d.rect.h * 0.3 && left < d.rect.x + d.rect.w && left > d.rect.x - 0.25) return true
      // Text set beside the board, from its top down (wrapped around it): it reads after the diagram, even when the
      // PDF stores it before the board ("1. Ra7, Kg8" to the right of the position it starts from).
      return left >= d.rect.x + d.rect.w - 0.01 && top >= d.rect.y - 0.02 && top < d.rect.y + d.rect.h * 0.5
    })
    // Puzzle books number their diagrams ("43" beside the board's top-left corner);
    // solutions pages then refer to them by that number.
    const num = numberFor(layer, d.rect)
    if (num) fig.dataset.num = num
    layer.insertBefore(fig, after ?? null)
  }
}

function numberFor(layer: HTMLDivElement, r: Diagram['rect']): string | undefined {
  let best: { n: string; dist: number } | undefined
  for (const s of layer.querySelectorAll<HTMLSpanElement>(':scope > div > *')) {
    const t = s.textContent?.trim() ?? ''
    if (!/^\d{1,4}\.?$/.test(t)) continue
    const x = parseFloat(s.style.left) / 100
    const y = parseFloat(s.style.top) / 100
    if (x < r.x - 0.15 || x > r.x + Math.min(0.05, r.w * 0.2) || y < r.y - 0.05 || y > r.y + r.h * 0.25) continue
    // The board's own rank labels (a column of 1 to 8) are not a diagram number.
    if (/^[1-8]$/.test(t) && rankColumn(layer, x, r)) continue
    const dist = Math.hypot(x - r.x, y - r.y)
    if (!best || dist < best.dist) best = { n: t.replace('.', ''), dist }
  }
  return best?.n
}

/** Whether a column of digits 1 to 8 runs down beside the board at `x`: its rank labels. Only digits level with the
 *  board count, so a puzzle book's numbers set one per board in the same column ("1", "2", "3" down the page, The
 *  Woodpecker Method) are still diagram numbers. */
function rankColumn(layer: HTMLDivElement, x: number, r: Diagram['rect']): boolean {
  let n = 0
  for (const s of layer.querySelectorAll<HTMLSpanElement>(':scope > div > *')) {
    if (!/^\s*[1-8]\s*$/.test(s.textContent ?? '') || Math.abs(parseFloat(s.style.left) / 100 - x) >= 0.01) continue
    const y = parseFloat(s.style.top) / 100
    if (y >= r.y - 0.01 && y <= r.y + r.h) n++
  }
  return n >= 3
}
