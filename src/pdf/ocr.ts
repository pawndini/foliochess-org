import type { PDFPageProxy } from './pdf'
import { Chess } from 'chess.js'
import { cleanNotation, readFigurines } from '../chess/notation'
import { playMove } from '../chess/san'

export const OCR_REVISION = 4

export interface OcrWord {
  text: string
  x: number
  y: number
  w: number
  h: number
  /** Identifies a numbered line recovered from a printed score. */
  scoreRow?: number
  scoreBlock?: number
  scoreChecked?: boolean
}

declare global {
  interface Window {
    folioChessOcr?: { recognize: (png: ArrayBuffer) => Promise<OcrWord[]> }
  }
}

// Keep score rows together even if White and Black are printed in separate columns.
const NUMBER = /^(?:[1-9]\d{0,2}|[Il])(?:\.{1,3}|…)/
const SAN = /^(?:(?:[QRBN♕♖♗♘♛♜♝♞](?:[a-h][1-8]?|[1-8])?|[K♔♚])x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=?[QRBN])?|[O0]-[O0](?:-[O0])?)[+#†‡!?]*$/
const middle = (word: OcrWord) => word.y + word.h / 2
const sameRow = (a: OcrWord, b: OcrWord) => Math.abs(middle(a) - middle(b)) < Math.max(a.h, b.h) * 0.55

function groupRows(words: OcrWord[]): OcrWord[][] {
  const rows: OcrWord[][] = []
  const scores = new Map<number, OcrWord[]>()
  for (const word of [...words].sort((a, b) => middle(a) - middle(b))) {
    if (word.scoreRow !== undefined) {
      const score = scores.get(word.scoreRow) ?? []
      score.push(word)
      scores.set(word.scoreRow, score)
      continue
    }
    const row = rows.at(-1)
    if (row && sameRow(row[0], word)) row.push(word)
    else rows.push([word])
  }
  return [...rows, ...scores.values()].sort((a, b) => a[0].y - b[0].y)
    .map((row) => row.sort((a, b) => a.x - b.x))
}

const ANNOTATION = /^[+#†‡!?]+$/
const PRINTED_NUMBER = /^([1-9Iil][0-9IilOo]{0,2})\)?[.,](?![.…])/

function digits(text: string) {
  return text.replace(/[Iil]/g, '1').replace(/[Oo]/g, '0')
}

function scoreWord(text: string) {
  // Capitalized file letters occur in scanned scores such as "6. BC4 +".
  return cleanNotation(text
    .replace(PRINTED_NUMBER, (_token, number: string) => `${digits(number)}.`)
    .replace(/(?<=^|\.)8(?=[1-8][+#†‡!?]*$)/g, 'g')
    .replace(/(?<=^|[.])[kqrnb](?=[A-H][1-8])/g, (c) => c.toUpperCase())
    .replace(/(?<=[KQRBN][xX]?)[A-H](?=[1-8](?!\w))/g, (c) => c.toLowerCase())
    .replace(/(?<=^|\.)[éÉ](?=x[a-h][1-8][+#†‡!?]*$)/g, 'e')
    .replace(/(?<=^|[.xKQRBN])[A-HéÉ](?=[1-8][+#†‡!?]*$)/g, (c) => c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())
    .replace(/([a-h])é(?=[+#†‡!?]*$)/, (_token, file: string) => `${file}6`))
}

function readScore(words: OcrWord[]) {
  if (!words.length) return null
  return readScoreText(words.map((w) => scoreWord(w.text)).join(' '))
}

function readScoreText(text: string) {
  const normalized = text.replace(/\s+(?=[+#†‡!?])/g, '')
  const prefix = NUMBER.exec(normalized)?.[0]
  if (!prefix) return null
  const moves = normalized.slice(prefix.length).trim().split(/\s+/)
  if (moves.length > 2 || !moves.every((move) => SAN.test(move))) return null
  return { prefix: prefix.replace(/^[Il]/, '1'), moves }
}

function isInlineScore(words: OcrWord[]) {
  const runs = words.map((word) => scoreWord(word.text)).join(' ').split(/\s+(?=\d{1,3}(?:\.|…))/)
  return runs.length >= 2 && runs.every(readScoreText)
}

function recoverRank(word: OcrWord) {
  // In a verified score column, these damaged glyphs can occupy the rank in a square.
  const text = word.text.replace(/([a-h])([dé?])(?=[+#†‡!?]*$)/, (_all, file: string, rank: string) =>
    `${file}${rank === 'd' ? '4' : rank === 'é' ? '6' : '7'}`).replace(/([a-h][1-8])[t2]$/, '$1')
  return text === word.text ? word : { ...word, text }
}

function splitRow(row: OcrWord[], aspect: number): OcrWord[][] {
  const parts: OcrWord[][] = [[row[0]]]
  for (let i = 1; i < row.length; i++) {
    const word = row[i]
    const previous = row[i - 1]
    const part = parts.at(-1)!
    const gap = word.x - previous.x - previous.w
    if (gap > 2.5 * aspect * previous.h && (gap > 0.15 || !readScore([...part, word]))) parts.push([word])
    else part.push(word)
  }
  return parts
}

async function recognize(canvas: HTMLCanvasElement) {
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not prepare the page image.')), 'image/png')
  })
  return window.folioChessOcr!.recognize(await png.arrayBuffer())
}

export async function recognizePage(page: PDFPageProxy, signal: AbortSignal) {
  const base = page.getViewport({ scale: 1 })
  const longEdge = Math.max(base.width, base.height)
  const canvas = document.createElement('canvas')
  try {
    async function read(size: number) {
      signal.throwIfAborted()
      const viewport = page.getViewport({ scale: size / longEdge })
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      const task = page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport, background: 'white' })
      const cancel = () => task.cancel()
      signal.addEventListener('abort', cancel, { once: true })
      try {
        await task.promise
        signal.throwIfAborted()
        return await recognize(canvas)
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    const words = await read(2050)
    const aspect = base.height / base.width
    // Recover clipped beginnings or endings before grouping the numbered rows. Some OCR engines return
    // only the middle of a score on the full-page pass, including none of the first move number's glyphs.
    await fillScoreRows(canvas, words, aspect, signal)
    await recoverNumberedScores(canvas, words, signal)
    return { words, aspect }
  } finally {
    canvas.width = canvas.height = 0
  }
}

function printedNumber(word: OcrWord) {
  const m = PRINTED_NUMBER.exec(word.text)
  return m ? Number(digits(m[1])) : 0
}

/** Re-read damaged rows inside an aligned score. Number and layout anchor the crop even if SAN was misread. */
async function recoverNumberedScores(canvas: HTMLCanvasElement, words: OcrWord[], signal: AbortSignal) {
  const candidates = words.filter(printedNumber).sort((a, b) => a.y - b.y)
  const groups: OcrWord[][] = []
  for (const word of candidates) {
    const group = groups.find((rows) => {
      const last = rows.at(-1)!
      const steps = printedNumber(word) - printedNumber(last)
      const spacing = (word.y - last.y) / steps
      return steps >= 1 && steps <= 2 && Math.abs(word.x - rows[0].x) < 0.022 &&
        spacing > last.h * 0.8 && spacing < last.h * 3.3
    })
    if (group) group.push(word)
    else groups.push([word])
  }

  for (const [scoreBlock, group] of groups.filter((rows) => rows.length >= 3).entries()) {
    const first = group[0]
    const firstNumber = printedNumber(first)
    const last = group.at(-1)!
    const lastNumber = printedNumber(last)
    const spacing = (last.y - first.y) / (lastNumber - firstNumber)
    const rows = group.map((anchor) => {
      const expectedCenter = middle(first) + (printedNumber(anchor) - firstNumber) * spacing
      const center = (middle(anchor) + expectedCenter) / 2
      const nearby = words.filter((w) => (w === anchor || Math.abs(middle(w) - center) < spacing * 0.49) && w.x >= anchor.x - 0.008)
        .sort((a, b) => a.x - b.x)
      const firstGap = nearby.findIndex((w, i) => i > 0 && w.x - nearby[i - 1].x - nearby[i - 1].w > 0.15)
      return firstGap < 0 ? nearby : nearby.slice(0, firstGap)
    })
    const short = rows.filter((row) => row.length && row.length <= 6 && row.every((w) => w.text.length <= 10))
    if (short.length < group.length * 0.75 || !short.some(readScore)) continue
    const left = Math.max(0, first.x - 0.018)
    const right = Math.min(1, Math.max(...short.flat().map((w) => w.x + w.w)) + 0.012)
    const crop = document.createElement('canvas')
    crop.width = Math.ceil((right - left) * canvas.width)
    const normalHeight = group.map((w) => w.h).sort((a, b) => a - b)[Math.floor(group.length / 2)]
    const replies = short.flatMap((row) => readScore(row)?.moves.length === 2
      ? [row.findLast((word) => !ANNOTATION.test(word.text))!.x] : []).sort((a, b) => a - b)
    const replyX = replies[Math.floor(replies.length / 2)] ?? Infinity
    // A missed number can leave a physical row between aligned anchors or immediately above a score.
    // The inferred locations are crop guides. A move still has to be recognized from the scan.
    const observed = new Map(group.map((word, index) => [printedNumber(word), { word, row: rows[index] }]))
    const startNumber = firstNumber <= 3 ? 1 : firstNumber
    const anchors = Array.from({ length: lastNumber - startNumber + 1 }, (_, offset) => {
      const number = startNumber + offset
      const seen = observed.get(number)
      if (seen) return { anchor: seen.word, old: seen.row, inferred: false }
      const anchor = { ...first, text: `${number}.`, y: first.y + (number - firstNumber) * spacing }
      const old = words.filter((word) => sameRow(word, anchor) && word.x >= left && word.x <= right).sort((a, b) => a.x - b.x)
      return { anchor, old, inferred: true }
    })
    let position = startNumber === 1 ? new Chess().fen() : null
    function after(score: ReturnType<typeof readScore>) {
      if (!position || !score) return null
      const chess = new Chess(position)
      return score.moves.every((move) => playMove(chess, readFigurines(move), { explain: false }).ok) ? chess.fen() : null
    }

    try {
      for (const [index, { anchor, old, inferred }] of anchors.entries()) {
        signal.throwIfAborted()
        if (!inferred && !old.includes(anchor)) continue
        let row = old
        // An unreadable number between its immediate neighbors can be restored from the
        // row sequence when both printed moves are present and legal.
        const number = printedNumber(anchor)
        const bounded = inferred && position && observed.has(number - 1) && observed.has(number + 1)
        const restoreNumber = (list: OcrWord[]) => {
          const first = list[0]
          if (!bounded || !first || Math.abs(first.x - anchor.x) >= 0.016 || printedNumber(first) === number) return list
          const marker = /^(?:[\dIil]{1,3}|[^\w\s.,])?[.,](?![.…])/.exec(first.text)
          return marker ? [{ ...first, text: anchor.text + first.text.slice(marker[0].length) }, ...list.slice(1)] : list
        }
        if (bounded) {
          const numbered = restoreNumber(old).map(recoverRank)
          const score = readScore(numbered)
          if (score?.moves.length === 2 && after(score)) row = numbered
        }
        const prior = readScore(row)
        const shortInterior = prior?.moves.length === 1 && index + 1 < anchors.length
        const replyMissing = shortInterior && !old.some((word) => !printedNumber(word) && word.x >= replyX - 0.012)
        if ((inferred && row === old) || !prior || shortInterior || (position && !after(prior))) {
          // Keep the whole line, including descenders and checks. Isolated, enlarged strips separate the score
          // from diagrams and prose, which can bias the full-page OCR.
          const center = middle(anchor)
          const top = Math.max(0, center - normalHeight * 0.85)
          const bottom = Math.min(1, center + normalHeight * 0.85)
          crop.height = Math.max(1, Math.round((bottom - top) * canvas.height))
          const context = crop.getContext('2d', { willReadFrequently: true })!
          context.drawImage(canvas, left * canvas.width, top * canvas.height,
            (right - left) * canvas.width, (bottom - top) * canvas.height, 0, 0, crop.width, crop.height)
          const ink = context.getImageData(0, 0, crop.width, crop.height).data
          const band = inkRows(ink, crop.width, crop.height).sort((a, b) =>
            Math.abs(a[0] + a[1] - crop.height) - Math.abs(b[0] + b[1] - crop.height))[0] ?? [0, crop.height]
          const replyColumn = (replyX - left) * crop.width / (right - left)
          const gap = scoreGap(ink, crop.width, band[0], band[1], replyColumn)
          const hasReply = Number.isFinite(replyColumn) && rowHasInk(ink, crop.width, band[0], band[1], replyColumn - 5)
          const passes = [{ scale: 1.5, threshold: 0, gap: null }, { scale: 2, threshold: 175, gap: null },
            { scale: 0.55, threshold: 0, gap }, { scale: 0.68, threshold: 0, gap }, { scale: 1, threshold: 110, gap: null }]
          if (inferred || shortInterior) passes.unshift({ scale: 0.5, threshold: 0, gap: null }, { scale: 0.62, threshold: 0, gap: null })
          const map = (read: OcrWord[]) => read.map((word) => ({
            ...word, x: left + word.x * (right - left), y: top + word.y * (bottom - top),
            w: word.w * (right - left), h: word.h * (bottom - top),
          }))
          const fits = (candidate: ReturnType<typeof readScore>) => candidate &&
            Number.parseInt(candidate.prefix, 10) === number && (!position || after(candidate)) &&
            (!(hasReply || bounded) || candidate.moves.length === 2) &&
            (!replyMissing || (candidate.moves.length === 2 && candidate.moves[0] === prior.moves[0]))
          let corrected: OcrWord[] | undefined
          for (const pass of passes) {
            const mapped = restoreNumber(map(await recognizeScoreStrip(crop, band[0], band[1], pass.scale, pass.gap, pass.threshold)))
            const score = readScore(mapped)
            if (fits(score)) {
              row = mapped
              break
            }
            if (!corrected && position) {
              const alternative = mapped.map(recoverRank)
              if (fits(readScore(alternative))) corrected = alternative
            }
          }
          if (row === old && corrected) row = corrected
          if (row === old && hasReply && position) {
            const split = Math.max(1, Math.min(crop.width - 1, Math.floor(replyColumn - (band[1] - band[0]) * 0.65)))
            const side = left + (right - left) * split / crop.width
            const knownWhite = old.filter((word) => word.x < side)
            const knownBlack = old.filter((word) => word.x >= side)
            const leftScore = (list: OcrWord[]) => {
              const score = readScore(list)
              return score?.moves.length === 1 && Number.parseInt(score.prefix, 10) === number && !!after(score)
            }
            const rightScore = (list: OcrWord[]) => SAN.test(list.map((word) => scoreWord(word.text)).join(''))
            const whites = leftScore(knownWhite) ? [knownWhite] : []
            const blacks = rightScore(knownBlack) ? [knownBlack] : []
            if (!whites.length) whites.push(...(await recognizeScoreCell(crop, band, 0, split, signal)).map(map).filter(leftScore))
            if (!blacks.length) blacks.push(...(await recognizeScoreCell(crop, band, split, crop.width, signal)).map(map).filter(rightScore))
            const readings = new Map<string, OcrWord[]>()
            for (const white of whites) for (const black of blacks) {
              const words = [...white, ...black]
              const score = readScore(words)
              if (fits(score)) readings.set(score!.moves.join(' '), words)
            }
            if (readings.size === 1) row = readings.values().next().value!
          }
        }
        const score = readScore(row)
        const verified = !inferred || score?.prefix === anchor.text ? after(score) : null
        position = score?.moves.length === 2 ? verified : null
        if (inferred && (!score || score.prefix !== anchor.text)) continue
        for (const word of old) {
          const offset = words.indexOf(word)
          if (offset >= 0) words.splice(offset, 1)
        }
        words.push(...row.map((word) => ({ ...word, scoreRow: anchor.y, scoreBlock, scoreChecked: !!verified })))
      }
    } finally {
      crop.width = crop.height = 0
    }
  }
}

async function fillScoreRows(canvas: HTMLCanvasElement, words: OcrWord[], aspect: number, signal: AbortSignal) {
  const scores = groupRows(words).flatMap((row) => splitRow(row, aspect)).filter(readScore)
  const groups: OcrWord[][][] = []
  for (const row of scores) {
    const group = groups.find((g) => {
      const last = g.at(-1)![0]
      return Math.abs(row[0].x - last.x) < 0.025 && row[0].y - last.y < last.h * 3.5
    })
    if (group) group.push(row)
    else groups.push([row])
  }
  // Short notation rows beside a diagram can disappear in full-page OCR. Read the score's own block again.
  for (const group of groups.filter((g) => g.length >= 2).slice(0, 4)) {
    signal.throwIfAborted()
    const first = group[0][0]
    const left = Math.max(0, first.x - 0.025)
    const right = Math.min(1, Math.max(...group.flat().map((w) => w.x + w.w)) + 0.035)
    const top = Math.max(0, first.y - first.h * 4.5)
    const bottom = Math.min(1, group.at(-1)![0].y + first.h * 4.5)
    const replyX = Math.min(...group.flatMap((row) => readScore(row)?.moves.length === 2
      ? [row.findLast((word) => !ANNOTATION.test(word.text))!.x] : []))
    const crop = document.createElement('canvas')
    const width = (right - left) * canvas.width
    const height = (bottom - top) * canvas.height
    crop.width = Math.round(width)
    crop.height = Math.round(height)
    try {
      const ctx = crop.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(canvas, left * canvas.width, top * canvas.height, width, height, 0, 0, crop.width, crop.height)
      const ink = ctx.getImageData(0, 0, crop.width, crop.height).data
      const pageRows = groupRows(words)
      for (const [start, end] of inkRows(ink, crop.width, crop.height).slice(0, group.length + 4)) {
        const y = top + ((start + end) / 2 / crop.height) * (bottom - top)
        const knownRow = group.find((row) => Math.abs(middle(row[0]) - y) < first.h * 0.6)
        const known = knownRow && readScore(knownRow)
        if (known?.moves.length === 2) continue
        // Only retry aligned rows close to the score, where a short move was missed or misread.
        if (y < first.y - first.h * 3.6 || y > group.at(-1)![0].y + first.h * 3.6) continue
        const old = words.filter((w) => Math.abs(middle(w) - y) < first.h * 0.65 && w.x >= left && w.x <= right).sort((a, b) => a.x - b.x)
        // A trailing mark can look like a letter or digit. Confirm the move in an explicit citation on the same page.
        if (old.length === 2 && /^\d+\.{1,3}$/.test(old[0].text) && /[2t]$/.test(old[1].text)) {
          const san = old[1].text.slice(0, -1)
          const cited = pageRows.some((row) => row.length > 3 && row.some((word, i) =>
            [word.text, `${word.text}${row[i + 1]?.text ?? ''}`].some((text) => text.replace(/[.,;:!?)]*$/, '') === `${old[0].text}${san}`)))
          if (SAN.test(san) && cited) {
            old[1].text = san
            continue
          }
        }
        const replyColumn = (replyX - left) / (right - left) * crop.width
        const gap = Number.isFinite(replyX) ? scoreGap(ink, crop.width, start, end, replyColumn) : null
        const hasReplyInk = Number.isFinite(replyX) && rowHasInk(ink, crop.width, start, end, replyColumn - (end - start) * 0.5)
        if (known && !hasReplyInk) continue
        let best = knownRow
        let reply: OcrWord | undefined
        const passes: { scale: number; gap: [number, number] | null }[] = [{ scale: 0.5, gap: null }, { scale: 0.62, gap: null }]
        if (gap) passes.push({ scale: 0.55, gap }, { scale: 0.68, gap })
        passes.push({ scale: 1, gap: null })
        for (const pass of passes) {
          signal.throwIfAborted()
          const row = await recognizeScoreStrip(crop, start, end, pass.scale, pass.gap)
          const mapped = row.map((word) => ({
            text: word.text, x: left + word.x * (right - left), y: top + word.y * (bottom - top),
            w: word.w * (right - left), h: word.h * (bottom - top),
          }))
          const score = readScore(mapped)
          if (score && Math.abs(mapped[0].x - first.x) <= 0.025 &&
              (!known || (score.prefix === known.prefix && score.moves[0] === known.moves[0]))) {
            best = mapped
            if (score.moves.length === 2 || !hasReplyInk) break
          } else if (hasReplyInk && mapped.length === 1 && Math.abs(mapped[0].x - replyX) < 0.02 && SAN.test(scoreWord(mapped[0].text))) {
            reply ??= mapped[0]
          }
          if (best && reply && readScore([...best, reply])) {
            best = [...best, reply]
            break
          }
        }
        if (best && best !== knownRow) {
          for (const word of old) words.splice(words.indexOf(word), 1)
          words.push(...best)
        }
      }
    } finally {
      crop.width = crop.height = 0
    }
  }
  return words
}

function rowHasInk(pixels: Uint8ClampedArray, width: number, start: number, end: number, from: number) {
  const fromX = Math.max(0, Math.floor(from))
  let dark = 0
  for (let y = start; y < end; y++) {
    for (let x = fromX; x < width; x++) if (pixels[(y * width + x) * 4] < 140) dark++
  }
  return dark >= 20
}

function scoreGap(pixels: Uint8ClampedArray, width: number, start: number, end: number, replyColumn: number): [number, number] | null {
  const height = end - start
  let previous = -1
  for (let x = 0; x < width; x++) {
    let dark = false
    for (let y = start; y < end; y++) {
      if (pixels[(y * width + x) * 4] < 140) { dark = true; break }
    }
    if (!dark) continue
    if (previous >= 0 && x - previous > height * 2 && Math.abs(x - replyColumn) < height) {
      // Keep a normal word space between the two moves and remove only the extra blank pixels.
      return [Math.round(previous + height * 0.65), Math.round(x - height * 0.65)]
    }
    previous = x
  }
  return null
}

function inkRows(pixels: Uint8ClampedArray, width: number, height: number): [number, number][] {
  const rows: [number, number][] = []
  let start = -1
  for (let y = 0; y < height; y++) {
    let dark = 0
    for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4] < 140) dark++
    if (dark > width * 0.025) {
      if (start < 0) start = y
    } else if (start >= 0) {
      if (y - start >= 8) rows.push([start, y])
      start = -1
    }
  }
  return rows
}

async function recognizeScoreCell(crop: HTMLCanvasElement, band: [number, number], left: number, right: number, signal: AbortSignal) {
  const cell = document.createElement('canvas')
  cell.width = right - left
  cell.height = crop.height
  try {
    cell.getContext('2d')!.drawImage(crop, left, 0, cell.width, cell.height, 0, 0, cell.width, cell.height)
    const options: OcrWord[][] = []
    for (const [scale, threshold] of [[0.6, 0], [1, 0], [1.4, 160], [2, 0]]) {
      signal.throwIfAborted()
      const words = (await recognizeScoreStrip(cell, band[0], band[1], scale, null, threshold)).map((word) => ({
        ...word, x: (left + word.x * cell.width) / crop.width, w: word.w * cell.width / crop.width,
      }))
      if (words.length) options.push(words, words.map(recoverRank))
    }
    return options
  } finally {
    cell.width = cell.height = 0
  }
}

async function recognizeScoreStrip(crop: HTMLCanvasElement, start: number, end: number, scale: number, gap: [number, number] | null, threshold = 0) {
  const strip = document.createElement('canvas')
  const padding = 20
  const top = Math.max(0, start - 6)
  const height = Math.min(crop.height, end + 6) - top
  const width = crop.width
  const [cutStart, cutEnd] = gap ?? [width, width]
  const compressedWidth = width - (cutEnd - cutStart)
  const scaledWidth = Math.round(compressedWidth * scale)
  const scaledHeight = Math.round(height * scale)
  strip.width = scaledWidth + padding * 2
  strip.height = scaledHeight + padding * 2
  try {
    const ctx = strip.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, strip.width, strip.height)
    const split = cutStart * scaledWidth / compressedWidth
    ctx.drawImage(crop, 0, top, cutStart, height, padding, padding, split, scaledHeight)
    if (gap) ctx.drawImage(crop, cutEnd, top, width - cutEnd, height, padding + split, padding, scaledWidth - split, scaledHeight)
    if (threshold) {
      const image = ctx.getImageData(0, 0, strip.width, strip.height)
      for (let i = 0; i < image.data.length; i += 4) {
        const luminance = image.data[i] * 0.299 + image.data[i + 1] * 0.587 + image.data[i + 2] * 0.114
        image.data[i] = image.data[i + 1] = image.data[i + 2] = luminance < threshold ? 0 : 255
      }
      ctx.putImageData(image, 0, 0)
    }
    const words = await recognize(strip)
    return words.map((word) => {
      const x = (word.x * strip.width - padding) * compressedWidth / scaledWidth
      return {
        text: word.text, x: (x + (x >= cutStart ? cutEnd - cutStart : 0)) / width,
        y: (top + (word.y * strip.height - padding) * height / scaledHeight) / crop.height,
        w: word.w * strip.width * compressedWidth / scaledWidth / width, h: word.h * strip.height * height / scaledHeight / crop.height,
      }
    }).sort((a, b) => a.x - b.x)
  } finally {
    strip.width = strip.height = 0
  }
}

export function buildOcrText(page: number, words: OcrWord[], aspect: number) {
  const layer = document.createElement('div')
  layer.className = 'textLayer'
  layer.dataset.page = String(page)
  layer.dataset.ocr = '1'
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = '100px serif'
  const scoreBlocks = new Map<number, HTMLDivElement>()
  for (const row of groupRows(words)) {
    for (const part of splitRow(row, aspect)) {
      const score = readScore(part) || isInlineScore(part)
      const first = part[0]
      let paragraph = first.scoreBlock === undefined ? undefined : scoreBlocks.get(first.scoreBlock)
      if (!paragraph) {
        paragraph = document.createElement('div')
        paragraph.dataset.top = String(first.y)
        paragraph.dataset.left = String(first.x)
        layer.append(paragraph)
        if (first.scoreBlock !== undefined) scoreBlocks.set(first.scoreBlock, paragraph)
      }
      part.forEach((word, i) => {
        const span = document.createElement(score ? 'b' : 'span')
        if (word.scoreChecked) span.dataset.checkedOcr = '1'
        const text = score ? scoreWord(word.text) : word.text
        const corrected = score && i === 0 ? text.replace(/^[Il](?=\.)/, '1') : text
        const next = part[i + 1]
        span.textContent = corrected + (score && next && ANNOTATION.test(next.text) ? '' : ' ')
        const fontSize = word.h * aspect * 1.15
        span.style.left = `${word.x * 100}%`
        span.style.top = `${(word.y - word.h * 0.16) * 100}%`
        span.style.fontFamily = 'serif'
        span.style.fontSize = `calc(var(--pw) * ${fontSize})`
        const width = measure.measureText(corrected).width * fontSize / 100
        if (width > 0) span.style.transform = `scaleX(${word.w / width})`
        paragraph.append(span)
      })
    }
  }
  return layer
}
