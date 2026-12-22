// The EPUB reader: chapters as one scrolling text, diagrams found in the
// book's images, the same analysis panel as PDFs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { openEpub, DrmError, type EpubBook } from './epub'
import { readImage, type ImageRead } from './find'
import { carries, gamePgn, highlightMove, linkMoves, reportProblems, unlinkMoves, type LinkStats, type MoveCarry, type MoveLink, type MoveProblem } from './moves'
import { AnalysisPanel } from '../analysis/AnalysisPanel'
import { AnalysisDock } from '../analysis/AnalysisDock'
import { useAnalysisToggle } from '../analysis/useAnalysisToggle'
import { EngineMenuButton } from '../analysis/EngineMenuButton'
import { PanelDivider } from '../PanelDivider'
import { usePanelWidth } from '../usePanelWidth'
import { warmUpRecognizer } from '../recognition/recognizer'
import { VISION_LANES } from '../recognition/vision'
import { settled, settleSide, sideFromCaption, sideNote } from '../chess/position'
import type { Diagram, NormRect } from '../chess/types'
import { getBook, listDiagrams, putDiagram, deleteDiagram, updateBook, StorageFullError } from '../storage/db'
import './epub.css'

interface Props {
  bookHash: string
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  onExit: () => void
  onTitleChange?: (bookHash: string, title: string) => void
}

const DOUBLE_TAP_MS = 350
const EMPTY = '8/8/8/8/8/8/8/8'

/** Text around a picture: its caption, the alt text, the line after it. */
function captionFor(el: Element): { near: string; before: string } {
  // The largest ancestor that is still caption-sized (a figure, a short paragraph).
  let block: Element = el
  for (let p = el.parentElement; p && p.localName !== 'section' && (p.textContent?.length ?? 0) < 300; p = p.parentElement) block = p
  const clip = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
  const near = [el.getAttribute('alt'), block.textContent, clip(block.nextElementSibling?.textContent, 200)].filter(Boolean).join(' ')
  return { near, before: clip(block.previousElementSibling?.textContent, 400).slice(-150) }
}

function pos(r: NormRect): string {
  return `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`
}

export function EpubReader({ bookHash, panelOpen, setPanelOpen, onExit, onTitleChange }: Props) {
  const [book, setBook] = useState<EpubBook | null>(null)
  const [title, setTitle] = useState('')
  useEffect(() => {
    onTitleChange?.(bookHash, title)
  }, [bookHash, onTitleChange, title])
  const [error, setError] = useState<string | null>(null)
  const [diagrams, setDiagrams] = useState<Diagram[]>([])
  const diagramsRef = useRef<Diagram[]>([])
  const [active, setActive] = useState<{ diagram: Diagram; startInEdit: boolean } | null>(null)
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 821px)').matches)
  const [panelWidth, setPanelWidth] = usePanelWidth()
  const [busyImg, setBusyImg] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fontScale, setFontScale] = useState(() => Number(localStorage.getItem('epub.font')) || 1)
  const [current, setCurrent] = useState(1)
  const currentRef = useRef(1)
  useEffect(() => {
    currentRef.current = current
  }, [current])
  const scrollRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLElement>(null)
  const sectionsRef = useRef<HTMLElement[]>([])
  const restored = useRef(false)
  const startChapter = useRef(1)
  const lastTap = useRef<{ key: string; t: number } | null>(null)
  // Moves in the text that can be played on the board.
  const links = useRef(new WeakMap<Element, MoveLink>())
  const [moveView, setMoveView] = useState<{ link: MoveLink; el: Element; n: number } | null>(null)
  // The whole game the clicked move belongs to (read at each click: a book's games grow as its text is linked).
  const moveGame = useMemo(() => (moveView ? gamePgn(moveView.link) : null), [moveView])
  useEffect(() => {
    diagramsRef.current = diagrams
  }, [diagrams])

  // Open the book from IndexedDB.
  useEffect(() => {
    let cancelled = false
    let opened: EpubBook | null = null
    ;(async () => {
      const rec = await getBook(bookHash)
      if (!rec) return setError('This book is no longer in your library.')
      setTitle(rec.name)
      startChapter.current = rec.lastPage || 1
      setCurrent(rec.lastPage || 1)
      try {
        opened = await openEpub(rec.file)
        if (cancelled) return opened.close()
        // Each picture gets a frame the diagram outlines are positioned in.
        for (const ch of opened.chapters) {
          for (const img of ch.images) {
            const fig = document.createElement('span')
            fig.className = 'epub-fig'
            fig.dataset.img = img.path
            const parent = img.el.parentNode
            img.el.replaceWith(fig)
            fig.appendChild(img.el)
            // A picture with no text beside it (the usual diagram) gets its own centred line;
            // small pictures inside a sentence (figurine notation) stay inline.
            const inText = Array.from(parent?.childNodes ?? []).some(
              (n) => n !== fig && ((n.nodeType === 3 && n.textContent?.trim()) || (n instanceof Element && /^(span|a|b|i|em|strong|sup|sub|small|img)$/.test(n.localName))),
            )
            if (!inText) fig.classList.add('block')
          }
        }
        sectionsRef.current = opened.chapters.map((ch) => {
          const section = document.createElement('section')
          section.className = 'epub-chapter'
          section.dataset.chapter = String(ch.index)
          section.dataset.path = ch.path
          section.appendChild(ch.body)
          return section
        })
        setDiagrams((await listDiagrams(bookHash)).map(settled))
        setBook(opened)
        // The book's own title reads better than its file name.
        const name = opened.title || rec.name
        setTitle(name)
        await updateBook(bookHash, { openedAt: Date.now(), pageCount: opened.chapters.length, name })
      } catch (e) {
        setError(e instanceof DrmError ? e.message : `Could not open this EPUB: ${(e as Error).message}`)
      }
    })()
    warmUpRecognizer()
    return () => {
      cancelled = true
      opened?.close()
    }
  }, [bookHash])

  // Put the chapters on the page. The sections were built once when the book
  // opened; re-attaching them just moves the same nodes.
  useEffect(() => {
    const root = textRef.current
    if (!book || !root) return
    root.replaceChildren(...sectionsRef.current)
    void relinkAll()
    if (!restored.current) {
      restored.current = true
      root.querySelector(`section[data-chapter="${startChapter.current}"]`)?.scrollIntoView()
    }
  }, [book])

  /**
   * Finds the moves in every chapter again (after new diagrams give fragments a
   * start), the chapter in view first, yielding between chapters so the page
   * stays responsive. Diagrams the games show were misread get fixed.
   *
   * A file of the reading order goes on from where the one before it left off (linkMoves' carry): converters split a
   * chapter into files anywhere, mid-game too. The chapter in view is linked first, with what the file before it
   * handed on last time; afterwards every file whose predecessor now hands on something else is linked again, in
   * reading order, so a game running over several files is one game.
   */
  const linkRun = useRef(0)
  const carried = useRef(new Map<HTMLElement, MoveCarry>())
  async function relinkAll() {
    const run = ++linkRun.current
    const sections = sectionsRef.current
    const at = Math.max(0, sections.findIndex((s) => Number(s.dataset.chapter) === currentRef.current))
    const order = [...sections.keys()].slice(at).concat([...sections.keys()].slice(0, at))
    const total = { moves: 0, games: 0, checkpoints: 0, matched: 0, fixed: 0, continued: [] as string[], problems: [] as (MoveProblem & { chapter: string })[] }
    const perFile = new Map<number, LinkStats>()
    // The carry each file was linked with this time.
    const linkedWith = new Map<number, MoveCarry | undefined>()
    const linkOne = async (i: number) => {
      const section = sections[i]
      const from = i > 0 ? carried.current.get(sections[i - 1]) : undefined
      unlinkMoves(section)
      const st = linkMoves(section, (fig) => diagramsRef.current.find((d) => d.img === (fig as HTMLElement).dataset.img), links.current, from)
      linkedWith.set(i, from)
      carried.current.set(section, st.carry)
      perFile.set(i, st)
      for (const f of st.fixes) {
        const d = diagramsRef.current.find((x) => x.id === f.id)
        if (!d) continue
        const fixed: Diagram = { ...d, placement: f.placement, sideToMove: f.side, sideSource: 'moves', minConfidence: 1, confidences: [], updatedAt: Date.now() }
        try {
          await putDiagram(fixed)
        } catch {
          continue // out of space: keep the picture's reading
        }
        diagramsRef.current = diagramsRef.current.map((x) => (x.id === d.id ? fixed : x))
        setDiagrams((ds) => ds.map((x) => (x.id === d.id ? fixed : x)))
        total.fixed++
      }
      await new Promise((r) => setTimeout(r, 0))
    }
    for (const i of order) {
      if (run !== linkRun.current) return
      await linkOne(i)
    }
    for (let i = 1; i < sections.length; i++) {
      if (run !== linkRun.current) return
      const now = carried.current.get(sections[i - 1])
      const was = linkedWith.get(i)
      if (now !== was && (carries(now) || carries(was))) await linkOne(i)
    }
    for (const [i, st] of [...perFile].sort((a, b) => a[0] - b[0])) {
      const path = sections[i].dataset.path ?? ''
      total.moves += st.moves
      total.games += st.games
      total.checkpoints += st.checkpoints
      total.matched += st.matched
      total.problems.push(...st.problems.map((x) => ({ ...x, chapter: path })))
      if (st.continued) total.continued.push(`${path}: ${st.continued.from === 'game' ? 'the game goes on at' : 'from the diagram before it,'} ${st.continued.label}`)
    }
    ;(window as unknown as { __moves?: typeof total }).__moves = total
    if (total.continued.length) console.info(`Moves: ${total.continued.length} file(s) go on from the file before them\n${total.continued.join('\n')}`)
    reportProblems(total.problems)
  }

  // Which chapter is being read: the one crossing the upper part of the view.
  const saveProgress = useRef<number | undefined>(undefined)
  useEffect(() => {
    const root = textRef.current
    const scroller = scrollRef.current
    if (!book || !root || !scroller) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue
          const n = Number((e.target as HTMLElement).dataset.chapter)
          setCurrent(n)
          window.clearTimeout(saveProgress.current)
          saveProgress.current = window.setTimeout(() => updateBook(bookHash, { lastPage: n }), 800)
        }
      },
      { root: scroller, rootMargin: '-30% 0px -65% 0px' },
    )
    root.querySelectorAll('section.epub-chapter').forEach((s) => io.observe(s))
    return () => io.disconnect()
  }, [book, bookHash])

  const byImage = useMemo(() => {
    const m = new Map<string, Diagram[]>()
    for (const d of diagrams) if (d.img) m.set(d.img, [...(m.get(d.img) ?? []), d])
    return m
  }, [diagrams])

  // Diagram outlines on the pictures.
  useEffect(() => {
    const root = textRef.current
    if (!book || !root) return
    root.querySelectorAll<HTMLElement>('.epub-fig').forEach((fig) => {
      fig.querySelectorAll('.hitbox, .selection').forEach((h) => h.remove())
      const ds = byImage.get(fig.dataset.img!) ?? []
      fig.classList.toggle('has-diagram', ds.length > 0)
      for (const d of ds) {
        const b = document.createElement('button')
        b.className = `hitbox${d.id === active?.diagram.id ? ' active' : ''}${d.minConfidence < 0.7 && !d.corrected ? ' doubtful' : ''}`
        b.setAttribute('style', pos(d.rect))
        b.dataset.id = d.id
        b.title = 'Double-tap to analyze'
        b.setAttribute('aria-label', 'Diagram. Double-tap to analyze.')
        fig.appendChild(b)
      }
      if (busyImg === fig.dataset.img) {
        const s = document.createElement('div')
        s.className = 'selection busy'
        s.setAttribute('style', 'left:0;top:0;width:100%;height:100%')
        s.textContent = 'Reading…'
        fig.appendChild(s)
      }
    })
  }, [book, byImage, active, busyImg])

  function toDiagram(chapter: number, img: string, el: Element, found: ImageRead | null): Diagram {
    const cap = captionFor(el)
    const captionSide = sideFromCaption(cap.near) ?? found?.marker ?? sideFromCaption(cap.before)
    const placement = found?.read.placement ?? EMPTY
    const side = settleSide(placement, captionSide ?? 'w', captionSide ? 'caption' : 'default')
    const now = Date.now()
    return {
      id: crypto.randomUUID(),
      bookHash,
      page: chapter,
      img,
      rect: found?.rect ?? { x: 0, y: 0, w: 1, h: 1 },
      placement,
      orientation: found?.read.orientation ?? 'white',
      sideToMove: side.side,
      sideSource: side.source,
      minConfidence: found?.read.minConfidence ?? 0,
      confidences: found?.read.confidences ?? [],
      corrected: false,
      createdAt: now,
      updatedAt: now,
    }
  }

  async function store(ds: Diagram[]) {
    for (const d of ds) await putDiagram(d)
    diagramsRef.current = [...diagramsRef.current, ...ds]
    setDiagrams((cur) => [...cur, ...ds])
  }

  /** Finds the diagrams in every picture of one chapter. */
  async function scanChapter(n: number) {
    if (!book) return
    const ch = book.chapters[n - 1]
    const seen = new Set<string>()
    for (const img of ch.images) {
      if (seen.has(img.path) || diagramsRef.current.some((d) => d.img === img.path)) continue
      seen.add(img.path)
      const blob = book.blob(img.path)
      if (!blob) continue
      const found = await readImage(blob)
      if (found.length) await store(found.map((f) => toDiagram(n, img.path, img.el, f)))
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
    if (!book) return
    let stopped = false
    ;(async () => {
      const rec = await getBook(bookHash)
      const start = (rec?.scannedUpTo ?? 0) + 1
      const total = book.chapters.length
      if (start > total) return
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
          const n = cursor++
          if (n > total) return
          try {
            await scanChapter(n)
          } catch (e) {
            if (e instanceof StorageFullError) {
              full = true
              return
            }
            console.warn(`chapter ${n}: ${(e as Error).message}`)
          }
          if (stopped) return
          done.add(n)
          finished++
          while (done.has(upTo + 1)) upTo++
          const resumeAt = upTo
          saving = saving.then(() => updateBook(bookHash, { scannedUpTo: resumeAt }))
          setProgress({ done: start - 1 + finished, total })
          await new Promise((r) => setTimeout(r, 0))
        }
      }
      await Promise.all(Array.from({ length: VISION_LANES }, lane))
      await saving
      if (stopped) return
      void relinkAll()
      setProgress(null)
      if (full) {
        setNotice(`Diagram finding stopped: ${new StorageFullError().message} It will continue the next time you open this book.`)
        return
      }
      const n = diagramsRef.current.length
      setNotice(
        n
          ? `Book processed: ${n} diagram${n === 1 ? '' : 's'} found. Double-tap any diagram to analyze it.`
          : book.chapters.some((c) => c.images.length)
            ? 'Book processed: no diagram pictures found. Double-tap any picture to read it as a diagram.'
            : 'This EPUB has no pictures at all, so there are no diagrams to find. Copies made by automatic text conversion often lose them; the PDF of the same book may work better.',
      )
    })()
    return () => {
      stopped = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, bookHash])

  /** A double-tap on a picture that has no diagram yet: read it now. */
  async function readByHand(fig: HTMLElement) {
    if (!book || busyImg) return
    const path = fig.dataset.img!
    const el = fig.querySelector('[data-epub-img]')!
    const chapter = Number(fig.closest<HTMLElement>('section.epub-chapter')?.dataset.chapter ?? current)
    const blob = book.blob(path)
    if (!blob) return
    setBusyImg(path)
    setNotice(null)
    try {
      const found = await readImage(blob, true)
      const ds = found.length ? found.map((f) => toDiagram(chapter, path, el, f)) : [toDiagram(chapter, path, el, null)]
      await store(ds)
      const first = found[0]
      const doubtful = !first || !first.read.reliable || !first.read.plausible
      if (!first) setNotice('No board found in this picture. Set up the position by hand.')
      else if (doubtful) setNotice('Some squares were hard to read. Please check the position.')
      setActive({ diagram: ds[0], startInEdit: doubtful })
      setPanelOpen(true)
    } catch (e) {
      setNotice(e instanceof StorageFullError ? e.message : `Recognition failed: ${(e as Error).message}`)
    } finally {
      setBusyImg(null)
    }
  }

  const open = useCallback((d: Diagram) => {
    setMoveView(null)
    setActive({ diagram: d, startInEdit: false })
    setPanelOpen(true)
  }, [setPanelOpen])

  function doubleTapped(key: string) {
    const now = performance.now()
    if (lastTap.current?.key === key && now - lastTap.current.t < DOUBLE_TAP_MS) {
      lastTap.current = null
      return true
    }
    lastTap.current = { key, t: now }
    return false
  }

  function onPointerUp(e: React.PointerEvent) {
    const t = e.target as HTMLElement
    const hit = t.closest<HTMLElement>('.hitbox')
    if (hit) {
      const d = diagramsRef.current.find((x) => x.id === hit.dataset.id)
      if (d && doubleTapped(d.id)) open(d)
      return
    }
    const fig = t.closest<HTMLElement>('.epub-fig')
    if (fig && !fig.classList.contains('has-diagram') && doubleTapped(`img:${fig.dataset.img}`)) void readByHand(fig)
  }

  function onClick(e: React.MouseEvent) {
    const mv = (e.target as HTMLElement).closest<HTMLElement>('span.mv')
    const ml = mv && links.current.get(mv)
    if (mv && ml) {
      textRef.current?.querySelectorAll('span.mv.current').forEach((x) => x.classList.remove('current'))
      mv.classList.add('current')
      setActive(null)
      setMoveView((v) => ({ link: ml, el: mv, n: (v?.n ?? 0) + 1 }))
      setPanelOpen(true)
      return
    }
    const link = (e.target as HTMLElement).closest<HTMLElement>('[data-epub-link]')
    if (!link) return
    e.preventDefault()
    const [path, id] = link.dataset.epubLink!.split('#')
    const section = textRef.current?.querySelector(`section[data-path="${CSS.escape(path)}"]`)
    const target = (id && section?.querySelector(`[id="${CSS.escape(id)}"]`)) || section
    target?.scrollIntoView()
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const hit = (e.target as HTMLElement).closest<HTMLElement>('.hitbox')
    if (e.key !== 'Enter' || !hit) return
    const d = diagramsRef.current.find((x) => x.id === hit.dataset.id)
    if (d) open(d)
  }

  function goTo(n: number) {
    textRef.current?.querySelector(`section[data-chapter="${n}"]`)?.scrollIntoView()
  }

  useEffect(() => {
    localStorage.setItem('epub.font', String(fontScale))
  }, [fontScale])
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

  const analysisToggle = useAnalysisToggle(panelOpen, panelOpen ? closePanel : () => setPanelOpen(true))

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
  }

  async function removeDiagram(d: Diagram) {
    await deleteDiagram(d.id)
    setDiagrams((ds) => ds.filter((x) => x.id !== d.id))
    setActive(null)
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
  const chapters = book?.chapters ?? []
  const chapterName = (n: number) => {
    const t = chapters[n - 1]?.title ?? `Section ${n}`
    return t.length > 40 ? `${t.slice(0, 39)}…` : t
  }

  return (
    <div
      className={`reader${panelOpen ? ' with-panel' : ''}`}
      style={wide ? ({ '--panel-w': `${panelWidth}px` } as React.CSSProperties) : undefined}
    >
      <header className="topbar">
        {onTitleChange ? <EngineMenuButton /> : <button onClick={onExit} aria-label="Back to library">← Library</button>}
        {!onTitleChange && <div className="title" title={title}>{title}</div>}
        <div className="topbar-tools">
          {book ? (
            <select className="chapter-select" value={current} onChange={(e) => goTo(Number(e.target.value))} aria-label="Chapter">
              {chapters.map((c) => (
                <option key={c.index} value={c.index}>
                  {c.title.slice(0, 60)}
                </option>
              ))}
            </select>
          ) : (
            <span className="muted small">Loading…</span>
          )}
          <button onClick={() => setFontScale((z) => Math.max(0.7, +(z - 0.1).toFixed(2)))} aria-label="Smaller text">A−</button>
          <button onClick={() => setFontScale((z) => Math.min(2, +(z + 0.1).toFixed(2)))} aria-label="Larger text">A+</button>
          {!panelOpen && analysisToggle}
        </div>
      </header>

      {progress && (
        <div className="progress" role="status">
          <div className="progress-bar" style={{ width: `${(100 * progress.done) / progress.total}%` }} />
          <span>
            {paused ? 'Paused' : 'Finding diagrams'}: {Math.min(progress.done + 1, progress.total)} of {progress.total} chapters · {diagrams.length} found
          </span>
          <button onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
        </div>
      )}
      {notice && (
        <div className="hint warn-hint" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}

      <div className="pages epub-pages" ref={scrollRef} onPointerUp={onPointerUp} onClick={onClick} onKeyDown={onKeyDown}>
        <article className="epub-text" ref={textRef} style={{ fontSize: `${fontScale * 100}%` }} />
      </div>

      {panelOpen && wide && <PanelDivider width={panelWidth} onChange={setPanelWidth} />}
      {panelOpen && <AnalysisDock toggle={analysisToggle}>
        {moveView && !d ? (
          <AnalysisPanel
            key={`mv:${moveView.n}`}
            placement={moveView.link.startFen.split(' ')[0]}
            sideToMove={moveView.link.startFen.split(' ')[1] === 'b' ? 'b' : 'w'}
            orientation="white"
            startFen={moveView.link.startFen}
            initialLine={moveView.link.sans.slice()}
            initialPly={moveView.link.ply}
            onPlyChange={(p) => highlightMove(textRef.current, links.current, moveView.link.sans, p)}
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
            subtitle={`${chapterName(d.page)} · ${note}`}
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
