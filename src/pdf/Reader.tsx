// The book reader: scrolling pages, manual diagram selection, analysis panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { openPdf, bookText, cropRegion, captionText, orientationFromLabels, type PDFDocumentProxy, type PDFPageProxy } from './pdf'
import { PageView } from './PageView'
import { FindInPdf } from './FindInPdf'
import { PageNavigation } from './PageNavigation'
import { classic, findDiagramRects, overlaps } from './detect'
import { AnalysisPanel } from '../analysis/AnalysisPanel'
import { AnalysisDock } from '../analysis/AnalysisDock'
import { useAnalysisToggle } from '../analysis/useAnalysisToggle'
import { EngineMenuButton } from '../analysis/EngineMenuButton'
import { PanelDivider } from '../PanelDivider'
import { usePanelWidth } from '../usePanelWidth'
import { recognizeDiagram, warmUpRecognizer } from '../recognition/recognizer'
import { VISION_LANES } from '../recognition/vision'
import { timed } from './scanprof'
import { settled, settleSide, sideFromCaption, sideNote, withMarker } from '../chess/position'
import type { Diagram, NormRect } from '../chess/types'
import { buildPageText, markNotation, placeDiagrams } from './textlayer'
import { buildOcrText, OCR_REVISION, recognizePage } from './ocr'
import { boardOf, markerReading, readSideMarkers } from './markers'
import { MARKER_TRUST } from '../recognition/side-marker'
import { centerMove, gamePgn, highlightMove, linkMoves, reportProblems, unlinkMoves, type MoveLink } from '../epub/moves'
import { getBook, listDiagrams, putDiagram, deleteDiagram, updateBook, StorageFullError, listOcrPages, putOcrPage } from '../storage/db'
import { PuzzleBook, PuzzleErrorBoundary } from '../puzzles/PuzzleBook'
import { buildPuzzles, readBook, readOutline, type BookRead, type Puzzle } from '../puzzles/book'
import '../puzzles/puzzles.css'

interface Props {
  bookHash: string
  /** The pages, or the book's diagrams as puzzles. */
  mode: 'book' | 'puzzles'
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  onMode: (m: 'book' | 'puzzles') => void
  onExit: () => void
  onTitleChange?: (bookHash: string, title: string) => void
}

export function Reader({ bookHash, mode, panelOpen, setPanelOpen, onMode, onExit, onTitleChange }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [title, setTitle] = useState('')
  const [aspect, setAspect] = useState(1.414)
  const [error, setError] = useState<string | null>(null)
  const [diagrams, setDiagrams] = useState<Diagram[]>([])
  // Mirror of `diagrams` for long-running loops, which would otherwise see stale state.
  const diagramsRef = useRef<Diagram[]>([])
  const [active, setActive] = useState<{ diagram: Diagram; startInEdit: boolean } | null>(null)
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 821px)').matches)
  const [panelWidth, setPanelWidth] = usePanelWidth()
  const [selecting, setSelecting] = useState(false)
  const [busy, setBusy] = useState<{ page: number; rect: NormRect } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [current, setCurrent] = useState(1)
  const [finding, setFinding] = useState(false)
  const findButton = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewWidth, setViewWidth] = useState(800)
  const restored = useRef(false)
  useEffect(() => {
    diagramsRef.current = diagrams
  }, [diagrams])
  // Selectable text for every page, and the moves linked in it.
  const [layers, setLayers] = useState<HTMLDivElement[]>([])
  const layersRef = useRef<HTMLDivElement[]>([])
  const pendingOcr = useRef(new Set<number>())
  const ocrTask = useRef<AbortController | null>(null)
  const [ocrAvailable, setOcrAvailable] = useState(false)
  const [ocrProgress, setOcrProgress] = useState<{ done: number; total: number } | null>(null)
  const [ocrMessage, setOcrMessage] = useState('')
  const links = useRef(new WeakMap<Element, MoveLink>())
  const [moveView, setMoveView] = useState<{ link: MoveLink; n: number } | null>(null)
  const movePress = useRef<{ x: number; y: number } | null>(null)
  // The whole game the clicked move belongs to (read at each click: a book's games grow as its text is linked).
  const moveGame = useMemo(() => (moveView ? gamePgn(moveView.link) : null), [moveView])

  // Load the book from IndexedDB.
  useEffect(() => {
    let cancelled = false
    let task: ReturnType<typeof openPdf> | null = null
    ;(async () => {
      const book = await getBook(bookHash)
      if (!book) return setError('This book is no longer in your library.')
      setTitle(book.name)
      setCurrent(book.lastPage || 1)
      try {
        if (cancelled) return
        task = openPdf(await book.file.arrayBuffer())
        const d = await task.promise
        if (cancelled) return
        const first = await d.getPage(1)
        setAspect(first.view[3] / first.view[2])
        setDiagrams((await listDiagrams(bookHash)).map(settled))
        setDoc(d)
        await updateBook(bookHash, { openedAt: Date.now(), pageCount: d.numPages })
      } catch (e) {
        setError(`Could not open this PDF: ${(e as Error).message}`)
      }
    })()
    warmUpRecognizer()
    return () => {
      cancelled = true
      task?.destroy()
    }
  }, [bookHash])

  useEffect(() => {
    onTitleChange?.(bookHash, title)
  }, [bookHash, onTitleChange, title])

  // Build the text of every page in the background (the page in view first), then link the moves.
  useEffect(() => {
    if (!doc) return
    let stopped = false
    ;(async () => {
      const built: HTMLDivElement[] = new Array(doc.numPages)
      const first = Math.min(Math.max(1, current), doc.numPages)
      const order = [...Array.from({ length: doc.numPages - first + 1 }, (_, i) => first + i), ...Array.from({ length: first - 1 }, (_, i) => i + 1)]
      let n = 0
      for (const p of order) {
        if (stopped) return
        try {
          built[p - 1] = await buildPageText(await doc.getPage(p), bookText(doc).take(p))
        } catch {
          built[p - 1] = Object.assign(document.createElement('div'), { className: 'textLayer' })
        }
        // Show the pages near the start right away; the rest arrive together.
        if (++n === 6 || n === order.length) setLayers([...built])
      }
      // The game's notation, where the book sets it in a font of its own that isn't named bold (a scan).
      markNotation(built)
      const saved = await listOcrPages(bookHash).catch(() => [])
      if (stopped) return
      pendingOcr.current = new Set(built.flatMap((layer, i) => layer.dataset.page && !layer.textContent?.trim() ? [i + 1] : []))
      for (const { page, words, aspect, revision } of saved) {
        if (!pendingOcr.current.has(page)) continue
        built[page - 1] = buildOcrText(page, words, aspect)
        if (revision === OCR_REVISION) pendingOcr.current.delete(page)
      }
      setOcrAvailable(!!window.folioChessOcr && pendingOcr.current.size > 0)
      layersRef.current = built
      ;(window as unknown as { __layers?: HTMLDivElement[] }).__layers = built
      setLayers(built)
      await relinkAll()
    })()
    return () => {
      stopped = true
      ocrTask.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc])

  async function runOcr() {
    if (!doc || !window.folioChessOcr || ocrTask.current || !pendingOcr.current.size) return
    const controller = new AbortController()
    ocrTask.current = controller
    const order = [...pendingOcr.current].sort((a, b) => Number(a < current) - Number(b < current) || a - b)
    let done = 0
    let unpublished = 0
    const publish = async () => {
      unpublished = 0
      setLayers([...layersRef.current])
      await relinkAll()
    }
    setOcrMessage('')
    setOcrProgress({ done, total: order.length })
    try {
      for (const number of order) {
        controller.signal.throwIfAborted()
        const page = await doc.getPage(number)
        const result = await recognizePage(page, controller.signal)
        controller.signal.throwIfAborted()
        await putOcrPage({ bookHash, page: number, revision: OCR_REVISION, ...result })
        layersRef.current[number - 1] = buildOcrText(number, result.words, result.aspect)
        pendingOcr.current.delete(number)
        unpublished++
        setOcrProgress({ done: ++done, total: order.length })
        if (done === 1 || unpublished >= 8) await publish()
      }
      setOcrMessage(`OCR complete · ${done} ${done === 1 ? 'page' : 'pages'} processed`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setOcrMessage(controller.signal.aborted ? `OCR stopped · ${done} pages saved` : `OCR stopped on page ${order[done] ?? order.at(-1)}. ${message}`)
    } finally {
      try {
        if (unpublished) await publish()
      } finally {
        ocrTask.current = null
        setOcrProgress(null)
        setOcrAvailable(pendingOcr.current.size > 0)
      }
    }
  }

  /** Finds the moves in the whole book again (after diagrams change), fixing diagrams the games show were misread. */
  const linking = useRef(Promise.resolve())
  function relinkAll() {
    linking.current = linking.current.then(async () => {
      const ls = layersRef.current
      if (!ls.length) return
      const t0 = performance.now()
      const byPg = new Map<number, Diagram[]>()
      for (const d of diagramsRef.current) byPg.set(d.page, [...(byPg.get(d.page) ?? []), d])
      unlinkMoves(ls)
      ls.forEach((l, i) => placeDiagrams(l, byPg.get(i + 1) ?? []))
      const st = linkMoves(ls, (fig) => diagramsRef.current.find((d) => d.id === (fig as HTMLElement).dataset.id), links.current)
      let fixed = 0
      for (const f of st.fixes) {
        const d = diagramsRef.current.find((x) => x.id === f.id)
        if (!d) continue
        const next: Diagram = { ...d, placement: f.placement, sideToMove: f.side, sideSource: 'moves', minConfidence: 1, confidences: [], updatedAt: Date.now() }
        try {
          await putDiagram(next)
        } catch {
          continue // out of space: keep the picture's reading
        }
        diagramsRef.current = diagramsRef.current.map((x) => (x.id === d.id ? next : x))
        setDiagrams((ds) => ds.map((x) => (x.id === d.id ? next : x)))
        fixed++
      }
      ;(window as unknown as { __moves?: unknown }).__moves = { ...st, fixes: undefined, carry: undefined, fixed, ms: Math.round(performance.now() - t0) }
      reportProblems(st.problems)
      setLinkRun((n) => n + 1)
    })
    return linking.current
  }

  // Puzzle book mode: the book's text is read for solutions after each pass of the move linker (which places the
  // diagrams in the text and reads their numbers); the puzzles themselves follow the diagrams as they are found.
  const [linkRun, setLinkRun] = useState(0)
  const [outline, setOutline] = useState<{ page: number; title: string }[]>([])
  const [bookRead, setBookRead] = useState<(BookRead & { ms: number }) | null>(null)
  useEffect(() => {
    if (doc) void readOutline(doc).then(setOutline)
  }, [doc])
  useEffect(() => {
    if (mode !== 'puzzles' || !linkRun) return
    const t = setTimeout(() => {
      const t0 = performance.now()
      const read = readBook(diagramsRef.current, layersRef.current)
      setBookRead({ ...read, ms: Math.round(performance.now() - t0) })
    }, 30)
    return () => clearTimeout(t)
  }, [mode, linkRun])
  const puzzles = useMemo(() => (mode === 'puzzles' ? buildPuzzles(diagrams, outline, bookRead) : []), [mode, diagrams, outline, bookRead])
  // For the end-to-end tests and for checking a book: what was matched, and how long the text took to read.
  useEffect(() => {
    if (mode !== 'puzzles') return
    ;(window as unknown as { __puzzles?: unknown }).__puzzles = {
      read: !!bookRead,
      ms: bookRead?.ms,
      list: puzzles.map((p) => ({ page: p.page, index: p.index, num: p.num, section: p.section, fen: p.solution?.startFen, sans: p.solution?.sans, uci: p.solution?.uci })),
    }
  }, [mode, puzzles, bookRead])

  /** Leaves puzzle mode for the page the puzzle is on, with its diagram open on the analysis board. */
  const scrollTo = useRef<number | null>(null)
  function showInBook(p: Puzzle) {
    scrollTo.current = p.page
    setMoveView(null)
    setActive({ diagram: p.diagram, startInEdit: false })
    setPanelOpen(true)
    onMode('book')
  }
  useEffect(() => {
    if (mode !== 'book' || scrollTo.current === null || !doc) return
    const page = scrollTo.current
    scrollTo.current = null
    restored.current = true
    requestAnimationFrame(() => scrollRef.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView())
  }, [mode, doc])

  function onClick(e: React.MouseEvent) {
    const press = movePress.current
    movePress.current = null
    if (selecting) return
    const mv = (e.target as HTMLElement).closest<HTMLElement>('span.mv')
    const ml = mv && links.current.get(mv)
    if (!mv || !ml) return
    // Suppress a text drag, but let a click open the move even if an earlier selection is still visible.
    const selection = window.getSelection()
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4 && selection?.toString()) return
    selection?.removeAllRanges()
    scrollRef.current?.querySelectorAll('span.mv.current').forEach((x) => x.classList.remove('current'))
    // A move printed in two pieces (symbol and square) is two spans with the same link.
    mv.closest('.textLayer')?.querySelectorAll('span.mv').forEach((x) => links.current.get(x) === ml && x.classList.add('current'))
    setActive(null)
    setMoveView((v) => ({ link: ml, n: (v?.n ?? 0) + 1 }))
    setPanelOpen(true)
  }

  // Track the available width for responsive page sizing.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setViewWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [doc, mode])

  const pageWidth = Math.round(Math.min(viewWidth - 24, 900) * zoom)

  function goToPage(page: number) {
    if (!doc || !Number.isInteger(page) || page < 1 || page > doc.numPages) return
    setCurrent(page)
    scrollRef.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: 'start', inline: 'nearest' })
  }

  useEffect(() => {
    if (!doc || mode !== 'book') return
    function find(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFinding(true)
        const input = document.querySelector<HTMLInputElement>('.pdf-find input')
        input?.focus()
        input?.select()
      }
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [doc, mode])

  // Where the reader is, as a share of the whole book, so the same spot stays in view when the pages
  // change size (zoom, or dragging the panel divider).
  const scrollShare = useRef<number | null>(null)
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    scrollShare.current = el.scrollTop / el.scrollHeight
    if (!restored.current || !el.children.length) return
    // Use a point near the top of the viewport so tall zoomed-in pages count as visible too.
    const readingLine = el.getBoundingClientRect().top + el.clientHeight / 4
    let first = 0
    let last = el.children.length - 1
    while (first < last) {
      const mid = Math.floor((first + last) / 2)
      if (el.children[mid].getBoundingClientRect().bottom <= readingLine) first = mid + 1
      else last = mid
    }
    setCurrent(first + 1)
  }
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && scrollShare.current != null) el.scrollTop = scrollShare.current * el.scrollHeight
  }, [pageWidth])

  // Jump back to the last page read, once (when the pages are shown: a book opened on its puzzles waits).
  useEffect(() => {
    if (!doc || restored.current || !scrollRef.current) return
    restored.current = true
    const el = scrollRef.current.querySelector(`[data-page="${current}"]`)
    el?.scrollIntoView()
  }, [doc, current, mode])

  useEffect(() => {
    if (!restored.current || mode !== 'book') return
    const timer = window.setTimeout(() => updateBook(bookHash, { lastPage: current }), 800)
    return () => window.clearTimeout(timer)
  }, [bookHash, current, mode])

  const byPage = useMemo(() => {
    const m = new Map<number, Diagram[]>()
    for (const d of diagrams) m.set(d.page, [...(m.get(d.page) ?? []), d])
    return m
  }, [diagrams])

  /** Recognize one region and store it as a diagram. */
  async function readRect(page: PDFPageProxy, rect: NormRect, tighten = false) {
    const [{ image, region }, labels] = await Promise.all([
      cropRegion(page, rect),
      orientationFromLabels(bookText(doc!), page.pageNumber, rect),
    ])
    // Page finders box the 8x8 squares and add 20% of the board width on each side.
    const hint = tighten
      ? (() => {
          const bw = rect.w / 1.4
          const bh = rect.h / 1.4
          const cx = rect.x + rect.w / 2
          const cy = rect.y + rect.h / 2
          return {
            x0: (cx - bw / 2 - region.x) / region.w,
            y0: (cy - bh / 2 - region.y) / region.h,
            x1: (cx + bw / 2 - region.x) / region.w,
            y1: (cy + bh / 2 - region.y) / region.h,
          }
        })()
      : null
    const read = await timed('vision.recognize', recognizeDiagram(image, labels, hint))
    // The board's 8x8 squares on the page: where the recognizer found them, else the box itself (side-to-move
    // markers are looked for beside them).
    const board = read?.box
      ? {
          x: region.x + read.box.x0 * region.w,
          y: region.y + read.box.y0 * region.h,
          w: (read.box.x1 - read.box.x0) * region.w,
          h: (read.box.y1 - read.box.y0) * region.h,
        }
      : rect
    if (tighten && read?.box) {
      // Snap the hit-box to the board the recognizer found (plus a thin margin).
      const b = read.box
      const x0 = region.x + b.x0 * region.w
      const y0 = region.y + b.y0 * region.h
      const w = (b.x1 - b.x0) * region.w
      const h = (b.y1 - b.y0) * region.h
      rect = { x: x0 - w * 0.03, y: y0 - h * 0.03, w: w * 1.06, h: h * 1.06 }
    }
    const caption = await captionText(bookText(doc!), page.pageNumber, rect)
    const captionSide = sideFromCaption(caption)
    const now = Date.now()
    const side = settleSide(read?.placement ?? '8/8/8/8/8/8/8/8', captionSide ?? 'w', captionSide ? 'caption' : 'default')
    const diagram: Diagram = {
      id: crypto.randomUUID(),
      bookHash,
      page: page.pageNumber,
      rect,
      placement: read?.placement ?? '8/8/8/8/8/8/8/8',
      orientation: read?.orientation ?? 'white',
      sideToMove: side.side,
      sideSource: side.source,
      minConfidence: read?.minConfidence ?? 0,
      confidences: read?.confidences ?? [],
      corrected: false,
      createdAt: now,
      updatedAt: now,
    }
    return { diagram, read, board }
  }

  /** Reads the side-to-move markers beside newly read diagrams of one page; `others` are the page's other diagrams. */
  async function markDiagrams(page: PDFPageProxy, fresh: { diagram: Diagram; board: NormRect }[], others: Diagram[]): Promise<Diagram[]> {
    if (!fresh.length) return []
    try {
      const found = await readSideMarkers(page, [...fresh.map((f) => f.board), ...others.map((k) => boardOf(k.rect))])
      return fresh.map((f, i) => withMarker(f.diagram, markerReading(found[i]), MARKER_TRUST))
    } catch (e) {
      console.warn(`page ${page.pageNumber}: side-to-move markers not read: ${(e as Error).message}`)
      return fresh.map((f) => f.diagram)
    }
  }

  async function onSelect(page: PDFPageProxy, rect: NormRect) {
    setSelecting(false)
    setBusy({ page: page.pageNumber, rect })
    setNotice(null)
    try {
      const got = await readRect(page, rect)
      const { read } = got
      // A box drawn over a diagram that is already there replaces it (a re-read).
      const replaced = diagramsRef.current.filter((k) => k.page === got.diagram.page && overlaps(k.rect, got.diagram.rect))
      const others = diagramsRef.current.filter((k) => k.page === got.diagram.page && !replaced.includes(k))
      const [diagram] = await markDiagrams(page, [got], others)
      await Promise.all(replaced.map((k) => deleteDiagram(k.id)))
      await putDiagram(diagram)
      diagramsRef.current = [...diagramsRef.current.filter((k) => !replaced.includes(k)), diagram]
      setDiagrams((ds) => [...ds.filter((k) => !replaced.some((r) => r.id === k.id)), diagram])
      const doubtful = !read || !read.reliable || !read.plausible
      if (!read) setNotice('No board found in that box. Set up the position by hand, or draw a tighter box.')
      else if (doubtful) setNotice('Some squares were hard to read. Please check the position.')
      setActive({ diagram, startInEdit: doubtful })
      setPanelOpen(true)
      void relinkAll()
    } catch (e) {
      setNotice(e instanceof StorageFullError ? e.message : `Recognition failed: ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }

  /** Find and read every diagram on one page; returns how many were added. */
  async function scanOne(pageNumber: number, thorough = false): Promise<number> {
    if (!doc) return 0
    const page = await timed('pdf.getPage', doc.getPage(pageNumber))
    const onPage = () => diagramsRef.current.filter((x) => x.page === pageNumber)
    const rects = (await findDiagramRects(page, thorough)).filter((r) => !onPage().some((k) => overlaps(k.rect, r)))
    let second: NormRect[] | null = null
    const fresh: { diagram: Diagram; board: NormRect }[] = []
    for (const rect of rects) {
      setBusy({ page: pageNumber, rect })
      // Boxes that look like a board are kept even when the read is doubtful:
      // they get an orange outline and open in the editor.
      let { diagram, read, board } = await readRect(page, rect, true)
      if (read && read.minConfidence < 0.6) {
        // A doubtful read: the classic finder's box for the same board sometimes
        // crops it in a way the reader handles better. Keep the better read.
        second ??= await classic(page).catch(() => [])
        const alt = second.find((r) => overlaps(r, rect))
        if (alt) {
          const again = await readRect(page, alt, true)
          const score = (r: typeof read) => (r ? (r.plausible ? 1 : 0) + r.minConfidence : -1)
          if (score(again.read) > score(read)) ({ diagram, read, board } = again)
        }
      }
      if (read && ![...onPage(), ...fresh.map((f) => f.diagram)].some((k) => overlaps(k.rect, diagram.rect))) fresh.push({ diagram, board })
    }
    // Once every board on the page is known: whose move each one is, from the marker printed beside it.
    let added = 0
    for (const diagram of await markDiagrams(page, fresh, onPage())) {
      if (onPage().some((k) => overlaps(k.rect, diagram.rect))) continue
      await putDiagram(diagram)
      diagramsRef.current = [...diagramsRef.current, diagram]
      setDiagrams((ds) => [...ds, diagram])
      added++
    }
    setBusy(null)
    return added
  }

  /** Re-scan the page in view (e.g. after removing a wrong diagram). */
  async function scanPage() {
    if (!doc) return
    setScanning(true)
    setNotice(null)
    try {
      const n = await scanOne(current, true)
      setNotice(
        n
          ? `Found ${n} diagram${n > 1 ? 's' : ''} on page ${current}. Double-tap one to analyze it.`
          : `No new diagrams found on page ${current}. You can still select one by hand.`,
      )
    } catch (e) {
      setNotice(`Scan failed: ${(e as Error).message}`)
    } finally {
      setBusy(null)
      setScanning(false)
    }
  }

  // Process the whole book once, in the background, resuming where it stopped.
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  useEffect(() => {
    pausedRef.current = paused
  }, [paused])
  useEffect(() => {
    if (!doc) return
    let stopped = false
    ;(async () => {
      const book = await getBook(bookHash)
      const start = (book?.scannedUpTo ?? 0) + 1
      const total = doc.numPages
      if (start > total) return
      // Several pages at once (one per vision worker). Pages can finish out of
      // order, so the saved resume point only moves past pages that are all done.
      let cursor = start
      let upTo = start - 1
      let finished = 0
      const done = new Set<number>()
      let saving = Promise.resolve()
      let full = false
      setProgress({ done: start - 1, total })
      const lane = async () => {
        while (!stopped && !full) {
          if (pausedRef.current) {
            await new Promise((r) => setTimeout(r, 300))
            continue
          }
          const p = cursor++
          if (p > total) return
          try {
            await scanOne(p)
          } catch (e) {
            if (e instanceof StorageFullError) {
              // Leave this page unmarked so processing resumes here once there is room.
              full = true
              return
            }
            console.warn(`page ${p}: ${(e as Error).message}`)
          }
          if (stopped) return
          done.add(p)
          finished++
          while (done.has(upTo + 1)) upTo++
          const resumeAt = upTo
          saving = saving.then(() => updateBook(bookHash, { scannedUpTo: resumeAt }))
          setProgress({ done: start - 1 + finished, total })
          await new Promise((r) => setTimeout(r, 0)) // let the UI breathe between pages
        }
      }
      await Promise.all(Array.from({ length: VISION_LANES }, lane))
      await saving
      if (full && !stopped) {
        setProgress(null)
        setNotice(`Diagram finding stopped: ${new StorageFullError().message} It will continue the next time you open this book.`)
        return
      }
      if (!stopped) {
        setProgress(null)
        void relinkAll()
        const n = diagramsRef.current.length
        setNotice(`Book processed: ${n} diagram${n === 1 ? '' : 's'} found. Double-tap any diagram to analyze it.`)
      }
    })()
    return () => {
      stopped = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, bookHash])

  // Diagrams saved before side-to-move markers were read get theirs now, page by page, in the background.
  useEffect(() => {
    if (!doc) return
    let stopped = false
    ;(async () => {
      const pages = [...new Set(diagramsRef.current.filter((d) => d.marker === undefined).map((d) => d.page))]
      let moved = false
      for (const p of pages) {
        if (stopped) return
        try {
          const page = await doc.getPage(p)
          const onPage = diagramsRef.current.filter((d) => d.page === p)
          const found = await readSideMarkers(page, onPage.map((d) => boardOf(d.rect)))
          for (const [i, was] of onPage.entries()) {
            // The diagram as it is now: the move linker may have changed it while the page was read.
            const d = diagramsRef.current.find((x) => x.id === was.id)
            if (!d || d.marker !== undefined || stopped) continue
            const next = withMarker(d, markerReading(found[i]), MARKER_TRUST)
            await putDiagram(next)
            diagramsRef.current = diagramsRef.current.map((x) => (x.id === d.id ? next : x))
            setDiagrams((ds) => ds.map((x) => (x.id === d.id ? next : x)))
            if (next.sideToMove !== d.sideToMove) moved = true
          }
        } catch (e) {
          if (e instanceof StorageFullError) return
          console.warn(`page ${p}: side-to-move markers not read: ${(e as Error).message}`)
        }
        await new Promise((r) => setTimeout(r, 0))
      }
      if (moved && !stopped) void relinkAll()
    })()
    return () => {
      stopped = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc])

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 821px)')
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])

  function closePanel() {
    setPanelOpen(false)
    if (!wide) {
      setActive(null)
      setMoveView(null)
    }
  }

  const puzzling = mode === 'puzzles'
  const showPanel = !puzzling && panelOpen
  const analysisToggle = useAnalysisToggle(showPanel, showPanel ? closePanel : () => setPanelOpen(true))

  async function saveCorrection(d: Diagram, next: Pick<Diagram, 'placement' | 'sideToMove' | 'orientation'>) {
    const updated: Diagram = {
      ...d,
      ...next,
      sideSource: next.sideToMove !== d.sideToMove ? 'user' : d.sideSource,
      corrected: true,
      updatedAt: Date.now(),
    }
    try {
      await putDiagram(updated)
    } catch (e) {
      setNotice(e instanceof StorageFullError ? e.message : `Could not save the correction: ${(e as Error).message}`)
      return
    }
    setDiagrams((ds) => ds.map((x) => (x.id === d.id ? updated : x)))
    setActive({ diagram: updated, startInEdit: false })
    diagramsRef.current = diagramsRef.current.map((x) => (x.id === d.id ? updated : x))
    void relinkAll()
  }

  async function removeDiagram(d: Diagram) {
    await deleteDiagram(d.id)
    setDiagrams((ds) => ds.filter((x) => x.id !== d.id))
    diagramsRef.current = diagramsRef.current.filter((x) => x.id !== d.id)
    setActive(null)
    void relinkAll()
  }

  if (error) {
    return (
      <div className="center">
        <p>{error}</p>
        <button onClick={onExit}>Back to library</button>
      </div>
    )
  }

  const d = active?.diagram
  const note = d ? sideNote(d) : ''
  const leadingButton = onTitleChange ? <EngineMenuButton /> : <button onClick={onExit} aria-label="Back to library">← Library</button>

  const modeSwitch = (
    <div className="mode-switch" role="group" aria-label="View">
      <button aria-pressed={!puzzling} onClick={() => onMode('book')}>Book</button>
      <button aria-pressed={puzzling} onClick={() => onMode('puzzles')} disabled={!doc}>Puzzles</button>
    </div>
  )

  if (puzzling) {
    const busyText = progress
      ? `Finding diagrams: page ${Math.min(progress.done + 1, progress.total)} of ${progress.total}${paused ? ' (paused)' : ''}`
      : doc && (!linkRun || !bookRead)
        ? "Reading the book's text for solutions"
        : null
    return (
      <div className="reader">
        <header className="topbar">
          {leadingButton}
          {!onTitleChange && <div className="title" title={title}>{title}</div>}
          <div className="topbar-tools">{modeSwitch}</div>
        </header>
        {doc ? (
          <PuzzleErrorBoundary onBack={() => onMode('book')}>
            <PuzzleBook bookHash={bookHash} puzzles={puzzles} busy={busyText} onShowInBook={showInBook} />
          </PuzzleErrorBoundary>
        ) : (
          <div className="puzzle-empty">Loading…</div>
        )}
      </div>
    )
  }

  return (
    <div
      className={`reader${showPanel ? ' with-panel' : ''}`}
      style={wide ? ({ '--panel-w': `${panelWidth}px` } as React.CSSProperties) : undefined}
    >
      <header className="pdf-toolbar">
        <div className="topbar">
        {leadingButton}
        {!onTitleChange && <div className="title" title={title}>{title}</div>}
        <div className="topbar-tools">
          {modeSwitch}
          {doc && <PageNavigation current={current} total={doc.numPages} onNavigate={goToPage} />}
          <div className="pdf-zoom" role="group" aria-label="Page zoom">
            <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} disabled={!doc || zoom <= 0.5} aria-label="Zoom out">−</button>
            <button onClick={() => setZoom(1)} disabled={!doc} aria-label="Reset zoom" title="Reset zoom">{Math.round(zoom * 100)}%</button>
            <button onClick={() => setZoom((z) => Math.min(3, z + 0.25))} disabled={!doc || zoom >= 3} aria-label="Zoom in">+</button>
          </div>
          <button ref={findButton} disabled={!doc} aria-pressed={finding} onClick={() => setFinding(!finding)} title="Find in PDF (Ctrl+F)">Find text</button>
          {window.folioChessOcr && (ocrAvailable || (doc && layersRef.current.length < doc.numPages)) && <button
            disabled={!ocrAvailable} onClick={() => ocrTask.current ? ocrTask.current.abort() : void runOcr()}
            title="Recognize text on scanned pages, starting with this page">{ocrProgress ? 'Stop OCR' : 'Run OCR'}</button>}
          <div className="pdf-diagram-tools">
            <button onClick={scanPage} disabled={!doc || scanning || selecting || (!!progress && !paused)} title="Search the page in view again">
              {scanning ? 'Scanning…' : '⌕ Find diagrams'}
            </button>
            {analysisToggle}
          </div>
          <button className={selecting ? 'primary' : ''} onClick={() => setSelecting(!selecting)} disabled={!doc}>
            {selecting ? 'Cancel' : '⬚ Select diagram'}
          </button>
        </div>
        </div>
        {finding && doc && <FindInPdf layers={layers} ready={layersRef.current.length === doc.numPages} linkRun={linkRun}
          scrollRef={scrollRef} onClose={() => { setFinding(false); findButton.current?.focus() }} />}
        {(ocrProgress || ocrMessage) && <div className="progress" role="status">
          {ocrProgress && <div className="progress-bar" style={{ width: `${100 * ocrProgress.done / ocrProgress.total}%` }} />}
          <span>{ocrProgress ? `Reading scanned text · ${ocrProgress.done} of ${ocrProgress.total} pages` : ocrMessage}</span>
          {!ocrProgress && <button aria-label="Dismiss OCR status" onClick={() => setOcrMessage('')}>×</button>}
        </div>}
      </header>

      {progress && (
        <div className="progress" role="status">
          <div className="progress-bar" style={{ width: `${(100 * progress.done) / progress.total}%` }} />
          <span>
            {paused ? 'Paused' : 'Finding diagrams'}: {Math.min(progress.done + 1, progress.total)} of {progress.total} pages · {diagrams.length} found
          </span>
          <button onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
        </div>
      )}
      {selecting && <div className="hint">Drag a box around a diagram. Include the coordinates if the book prints them.</div>}
      {notice && (
        <div className="hint warn-hint" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}

      <div
        className="pages"
        ref={scrollRef}
        onPointerDown={(e) => { movePress.current = e.button === 0 ? { x: e.clientX, y: e.clientY } : null }}
        onClick={onClick}
        onScroll={onScroll}
      >
        {doc &&
          Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (
            <PageView
              key={n}
              doc={doc}
              pageNumber={n}
              width={pageWidth}
              aspect={aspect}
              diagrams={byPage.get(n) ?? []}
              activeId={d?.id ?? null}
              selecting={selecting}
              busyRect={busy?.page === n ? busy.rect : null}
              onSelect={onSelect}
              onOpen={(x) => {
                setActive({ diagram: x, startInEdit: false })
                setPanelOpen(true)
              }}
              textLayer={layers[n - 1]}
            />
          ))}
      </div>

      {showPanel && wide && <PanelDivider width={panelWidth} onChange={setPanelWidth} />}
      {showPanel && <AnalysisDock>
        {moveView && !d ? (
          <AnalysisPanel
            key={`mv:${moveView.n}`}
            placement={moveView.link.startFen.split(' ')[0]}
            sideToMove={moveView.link.startFen.split(' ')[1] === 'b' ? 'b' : 'w'}
            orientation="white"
            startFen={moveView.link.startFen}
            initialLine={moveView.link.sans.slice()}
            initialPly={moveView.link.ply}
            onPlyChange={(p) => {
              const hit = highlightMove(layersRef.current, links.current, moveView.link.sans, p)
              // On a page whose text isn't attached yet: bring that page into view (gliding for a step of one
              // move), then center the move once its text has attached (within a couple of seconds; otherwise the
              // page stays in view).
              if (hit && !hit.el.isConnected) {
                const { el, step } = hit
                const page = layersRef.current.findIndex((l) => l?.contains(el)) + 1
                scrollRef.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: 'start', behavior: step ? 'smooth' : 'auto' })
                const t0 = performance.now()
                const wait = () => {
                  if (el.isConnected) centerMove(el, step)
                  else if (performance.now() - t0 < 2500) requestAnimationFrame(wait)
                }
                requestAnimationFrame(wait)
              }
            }}
            subtitle={`${moveView.link.label} · ${moveView.link.main ? 'from the game' : 'from a note'}`}
            game={moveGame}
          />
        ) : d ? (
          <AnalysisPanel
            key={`${d.id}:${d.updatedAt}`}
            placement={d.placement}
            sideToMove={d.sideToMove}
            orientation={d.orientation}
            confidences={d.corrected ? undefined : d.confidences}
            subtitle={`Page ${d.page} · ${note}`}
            startInEdit={active.startInEdit}
            onSave={(next) => saveCorrection(d, next)}
            onDelete={() => removeDiagram(d)}
            report={{ book: title, page: d.page }}
          />
        ) : (
          <AnalysisPanel
            key="start"
            placement="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"
            sideToMove="w"
            orientation="white"
            subtitle="Double-tap a diagram in the book to load it here"
          />
        )}
      </AnalysisDock>}
    </div>
  )
}
