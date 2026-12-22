import { useCallback, useEffect, useState } from 'react'
import { Library } from './library/Library'
import { BookView } from './BookView'
import { InfoPage, type InfoPageName } from './info/InfoPage'
import { onStorageBlocked } from './storage/db'
import { nativeEngine } from './analysis/nativeEngine'
import { EngineMenuButton } from './analysis/EngineMenuButton'

// Minimal hash routing so the back button and reloads work on any static host:
//   #/            library
//   #/book/<hash> reader
//   #/book/<hash>/puzzles  the book's diagrams as puzzles (PDFs)
//   #/credits, #/privacy, #/contact[?type=misread&...]  info pages
function readRoute(): string | null {
  const m = location.hash.match(/^#\/book\/([0-9a-f]{64})/)
  return m ? m[1] : null
}
function readMode(): 'book' | 'puzzles' {
  return /^#\/book\/[0-9a-f]{64}\/puzzles/.test(location.hash) ? 'puzzles' : 'book'
}
function readPage(): InfoPageName | null {
  const m = location.hash.match(/^#\/(credits|privacy|contact)(\?.*)?$/)
  return m ? (m[1] as InfoPageName) : null
}

export default function App() {
  const [book, setBook] = useState<string | null>(readRoute)
  const [page, setPage] = useState<InfoPageName | null>(readPage)
  const [mode, setMode] = useState(readMode)
  const [hash, setHash] = useState(location.hash)
  const [panelOpen, setPanelOpen] = useState(() => !!nativeEngine?.openMenu || window.matchMedia('(min-width: 821px)').matches)
  const [desktopTitle, setDesktopTitle] = useState<{ bookHash: string; title: string } | null>(null)
  const showBookTitle = useCallback((bookHash: string, title: string) => setDesktopTitle({ bookHash, title }), [])
  const goToLibrary = () => (location.hash = '#/')

  useEffect(() => {
    const on = () => {
      setBook(readRoute())
      setPage(readPage())
      setMode(readMode())
      setHash(location.hash)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])

  const content = page ? (
    <InfoPage key={hash} name={page} />
  ) : book ? (
    <BookView
      key={book}
      bookHash={book}
      mode={mode}
      panelOpen={panelOpen}
      setPanelOpen={setPanelOpen}
      onTitleChange={nativeEngine?.openMenu ? showBookTitle : undefined}
      onMode={(m) => (location.hash = `#/book/${book}${m === 'puzzles' ? '/puzzles' : ''}`)}
      onExit={goToLibrary}
    />
  ) : (
    <Library onOpen={(h) => (location.hash = `#/book/${h}`)} />
  )
  return (
    <>
      <StorageBlocked />
      {nativeEngine && <ChangesSavedNotice />}
      {nativeEngine?.openMenu ? (
        <div className="desktop-shell">
          <div className="desktop-tools">
            {book ? <button onClick={goToLibrary} aria-label="Back to library">← Library</button> : <EngineMenuButton />}
            {desktopTitle?.bookHash === book && <div className="desktop-book-title" title={desktopTitle.title}>{desktopTitle.title}</div>}
          </div>
          <div className="desktop-content">{content}</div>
        </div>
      ) : content}
    </>
  )
}

function ChangesSavedNotice() {
  const [notice, setNotice] = useState<number | null>(null)
  useEffect(() => {
    let timer: number | undefined
    let id = 0
    const unsubscribe = nativeEngine?.onSelection(() => {
      window.clearTimeout(timer)
      setNotice(++id)
      timer = window.setTimeout(() => setNotice(null), 3200)
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribe?.()
    }
  }, [])

  return <div role="status" aria-live="polite">
    {notice !== null && <div key={notice} className="changes-saved"><span aria-hidden="true">✓</span> Changes Saved</div>}
  </div>
}

/** Shown while the site's storage waits for an older FolioChess tab to close (a new version updates it). */
function StorageBlocked() {
  const [blocked, setBlocked] = useState(false)
  useEffect(() => onStorageBlocked(setBlocked), [])
  if (!blocked) return null
  return (
    <div className="storage-blocked" role="alert">
      FolioChess was updated. Close or reload your other FolioChess tabs to continue; this tab carries on by itself.
    </div>
  )
}
