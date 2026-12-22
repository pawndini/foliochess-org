// Opens a book in the reader that fits its format.
import { useEffect, useState } from 'react'
import { Reader } from './pdf/Reader'
import { EpubReader } from './epub/EpubReader'
import { getBook } from './storage/db'

interface Props {
  bookHash: string
  /** The book's pages, or its diagrams as puzzles (PDFs only). */
  mode: 'book' | 'puzzles'
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
  onMode: (m: 'book' | 'puzzles') => void
  onExit: () => void
  onTitleChange?: (bookHash: string, title: string) => void
}

export function BookView({ mode, onMode, ...readerProps }: Props) {
  const { bookHash } = readerProps
  const [format, setFormat] = useState<'pdf' | 'epub' | null>(null)
  useEffect(() => {
    let live = true
    getBook(bookHash).then((b) => live && setFormat(b?.format ?? 'pdf'))
    return () => {
      live = false
    }
  }, [bookHash])
  if (!format) return null
  return format === 'epub' ? (
    <EpubReader {...readerProps} />
  ) : (
    <Reader {...readerProps} mode={mode} onMode={onMode} />
  )
}
