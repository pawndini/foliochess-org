// Guest library and home page: books stored in this browser only.
import { useEffect, useRef, useState } from 'react'
import { deleteBook, getBook, hashFile, listBooks, putBook, STORAGE_FULL_MESSAGE, StorageFullError, type BookSummary } from '../storage/db'
import { freeSpace, isPersisted, requestPersistence } from '../storage/persist'
import './library.css'
import { Logo } from '../brand/Logo'
import { preloadVision, warmUpWorker } from '../recognition/vision'

// Cover swatches: a small checkerboard per book, its colours picked from the book's hash.
const SWATCHES: [string, string][] = [
  ['#f0d9b5', '#b58863'], // classic brown
  ['#eeeed2', '#769656'], // green
  ['#c8a27a', '#5a3d27'], // dark wood
  ['#dee3e6', '#8ca2ad'], // blue-grey
  ['#f3dfc1', '#a2694a'], // walnut
  ['#e8e0f0', '#8877b7'], // lilac
]

function Cover({ hash }: { hash: string }) {
  const [light, dark] = SWATCHES[parseInt(hash.slice(0, 4), 16) % SWATCHES.length]
  return (
    <div
      className="cover"
      aria-hidden
      style={{ backgroundImage: `repeating-conic-gradient(${dark} 0 25%, ${light} 0 50%)` }}
    />
  )
}


const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`

/** The sample book: Game 11 of the 2026 World Championship and 40 puzzles by level and theme, made for FolioChess
 *  (puzzles generated with Stockfish; scripts in the project files). */
const SAMPLES = {
  foliochess: {
    url: `${import.meta.env.BASE_URL}samples/foliochess-sample.pdf`,
    file: 'FolioChess Sample Book.pdf',
    label: 'a World Championship game and 40 puzzles',
  },
  /** Kept for the scan timing benchmark (?sample=capablanca). Chessage edition, CC BY-NC-ND 4.0; credited on the
   *  Credits page. */
  capablanca: {
    url: `${import.meta.env.BASE_URL}samples/my-chess-career.pdf`,
    file: 'My Chess Career - Capablanca (Chessage edition).pdf',
    label: 'My Chess Career by Capablanca',
  },
}
const SAMPLE = new URLSearchParams(location.search).get('sample') === 'capablanca' ? SAMPLES.capablanca : SAMPLES.foliochess

const STEPS = [
  { n: '1', title: 'Open a chess book', text: 'Pick a PDF or EPUB. It is read inside your browser and never uploaded.' },
  { n: '2', title: 'Diagrams are found for you', text: 'Every diagram is found and read once, in the background, while you start reading.' },
  { n: '3', title: 'Double-tap to play it', text: 'The position opens on a board with Stockfish. If a piece was misread, fix it in the editor.' },
]

export function Library({ onOpen }: { onOpen: (hash: string) => void }) {
  const [books, setBooks] = useState<BookSummary[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [kept, setKept] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    listBooks().then(setBooks)
    isPersisted().then(setKept)
  }, [])
  // Load the diagram models while the reader picks a book.
  useEffect(() => preloadVision(), [])

  async function add(file: File) {
    const format = /\.epub$/i.test(file.name) || file.type === 'application/epub+zip' ? 'epub' : /\.pdf$/i.test(file.name) || file.type === 'application/pdf' ? 'pdf' : null
    if (!format) {
      alertBox(setBusy, 'PDF and EPUB books are supported. DJVU is coming.')
      return
    }
    setBusy(`Adding ${file.name}…`)
    const hash = await hashFile(file)
    // Same book already here (even under another name): just open it.
    if (!(await getBook(hash))) {
      // Room for the book plus its diagrams; refuse early rather than half-save.
      const free = await freeSpace()
      if (free !== null && free < file.size * 1.2 + 5e6) {
        alertBox(setBusy, STORAGE_FULL_MESSAGE, 8000)
        return
      }
      const now = Date.now()
      try {
        await putBook({ hash, name: file.name.replace(/\.(pdf|epub)$/i, ''), size: file.size, format, pageCount: 0, addedAt: now, openedAt: now, lastPage: 1, file })
      } catch (e) {
        if (e instanceof StorageFullError) {
          alertBox(setBusy, e.message, 8000)
          return
        }
        throw e
      }
      // Ask once a book is worth keeping; browsers tie the answer to this moment.
      setKept(await requestPersistence())
    }
    setBusy(null)
    onOpen(hash)
  }

  async function trySample() {
    warmUpWorker()
    setBusy('Loading the sample book…')
    try {
      const res = await fetch(SAMPLE.url)
      if (!res.ok) throw new Error(String(res.status))
      const blob = await res.blob()
      await add(new File([blob], SAMPLE.file, { type: 'application/pdf' }))
    } catch {
      alertBox(setBusy, 'The sample book could not be loaded. Please try again.')
    }
  }

  async function remove(b: BookSummary) {
    if (!confirm(`Remove "${b.name}" from your FolioChess library?\n\nThis removes the library copy, saved diagrams, and reading and puzzle progress. The original file stays in its current folder.`)) return
    await deleteBook(b.hash)
    setBooks(await listBooks())
  }

  const total = books?.reduce((s, b) => s + b.size, 0) ?? 0

  return (
    <div
      className={`home${dragOver ? ' drag' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragOver) warmUpWorker()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        const f = e.dataTransfer.files[0]
        if (f) add(f)
      }}
    >
      <div className="home-floor" aria-hidden><div className="home-floor-plane" /></div>
      <div className="home-corner" aria-hidden />

      <div className="home-inner">
        <header className="home-nav">
          <div className="brand">
            <Logo />
            <span>FolioChess</span>
          </div>
          <span className="pill mono">
            <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden>
              <rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
            Books stay on this device
          </span>
        </header>

        <section className="hero">
          <h1>
            <span>Read the book.</span>
            <span className="gold">Play the position.</span>
          </h1>
          <p className="lede">Open a chess book, double-tap any diagram, and analyze it with Stockfish.</p>
          <div className="dropzone">
            <button
              className="cta"
              onClick={() => {
                warmUpWorker()
                input.current?.click()
              }}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                <path d="M12 16V4M6 10l6-6 6 6M4 20h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Open a PDF or EPUB
            </button>
            <input
              ref={input}
              type="file"
              accept="application/pdf,.pdf,application/epub+zip,.epub"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) add(f)
                e.target.value = ''
              }}
            />
            <p className={`hint-line${busy === STORAGE_FULL_MESSAGE ? ' warn' : ''}`}>{busy ?? 'or drop a file anywhere on this page'}</p>
          </div>
          <button className="sample-link" onClick={trySample} disabled={!!busy}>
            No book at hand? <span>Try a sample: {SAMPLE.label} →</span>
          </button>
        </section>


        {books && books.length > 0 && (
          <section className="shelf">
            <div className="shelf-head">
              <h2>Your books</h2>
              <span className="mono meta">
                {books.length} book{books.length === 1 ? '' : 's'} · {mb(total)}
                {kept && <span title="Your browser has agreed not to clear these books on its own."> · kept on this device</span>}
              </span>
            </div>
            <ul className="cards">
              {books.map((b) => {
                const pct = b.pageCount ? Math.round((100 * b.lastPage) / b.pageCount) : 0
                return (
                  <li key={b.hash} className="card">
                    <div className="card-top">
                      <Cover hash={b.hash} />
                      <div className="card-title">
                        <strong>{b.name}</strong>
                        <span className="mono meta">{b.format === 'epub' ? 'EPUB' : 'PDF'} · {mb(b.size)}</span>
                      </div>
                      <button className="trash" aria-label={`Remove ${b.name} from library`} title="Remove from library" onClick={() => remove(b)}>
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    </div>
                    <div className="card-progress">
                      <div className="row">
                        <span>{b.pageCount ? `${b.format === 'epub' ? 'Chapter' : 'Page'} ${b.lastPage} of ${b.pageCount}` : 'Not opened yet'}</span>
                        <span className="mono">{b.pageCount ? `${pct}%` : ''}</span>
                      </div>
                      <div className="bar"><div style={{ width: `${pct}%` }} /></div>
                    </div>
                    <button className="continue" onClick={() => onOpen(b.hash)}>
                      {b.pageCount ? 'Continue reading' : 'Start reading'} <span aria-hidden>→</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}


        <section className="how" aria-labelledby="how-title">
          <h2 id="how-title">How it works</h2>
          <ol className="steps">
            {STEPS.map((st) => (
              <li key={st.n}>
                <span className="step-n mono">{st.n}</span>
                <strong>{st.title}</strong>
                <p>{st.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <footer className="home-foot mono">
          <span>
            Analysis powered by Stockfish · <a href="#/credits">Credits &amp; licenses</a> · <a href="#/privacy">Privacy</a> · <a href="#/contact">Contact</a>
          </span>
          <span>Project by Salmane Lbadessi</span>
          <span className="foot-note">FolioChess opens DRM-free books you own. It does not remove copy protection.</span>
        </footer>
      </div>
    </div>
  )
}

function alertBox(set: (s: string | null) => void, msg: string, ms = 4000) {
  set(msg)
  setTimeout(() => set(null), ms)
}
