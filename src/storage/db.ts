// Guest storage: everything lives in this browser's IndexedDB.
// Books are keyed by a SHA-256 fingerprint of the file, so reopening the
// same book (or a copy of it) finds its diagrams without re-processing.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Diagram } from '../chess/types'
import type { OcrWord } from '../pdf/ocr'

export interface BookRecord {
  hash: string
  name: string
  size: number
  /** Missing on books added before EPUB support: those are PDFs. */
  format?: 'pdf' | 'epub'
  /** Pages for PDFs, chapters for EPUBs. */
  pageCount: number
  addedAt: number
  openedAt: number
  lastPage: number
  /** Pages 1..scannedUpTo have been searched for diagrams (process-once). */
  scannedUpTo?: number
  file: Blob
}

export type BookSummary = Omit<BookRecord, 'file'>

/** How a puzzle has gone (puzzle book mode). */
export interface PuzzleRecord {
  /** Solved at least once without the solution being shown. */
  solved: boolean
  /** The latest attempt needed help (a wrong move, a hint, or the solution): the puzzle is due for review. */
  review: boolean
  /** The solution was shown during the latest attempt. */
  revealed: boolean
  /** Attempts finished (solved or shown), wrong moves and hints, in all. */
  tries: number
  mistakes: number
  hints: number
  at: number
}

/** A book's puzzle progress: one record per diagram id, and the puzzle last open. */
export interface PuzzleProgress {
  bookHash: string
  last?: string
  records: Record<string, PuzzleRecord>
}

interface OcrPage {
  bookHash: string
  page: number
  aspect: number
  words: OcrWord[]
  revision?: number
}

interface ReaderDB extends DBSchema {
  books: { key: string; value: BookRecord }
  diagrams: { key: string; value: Diagram; indexes: { byBook: string } }
  puzzles: { key: string; value: PuzzleProgress }
  ocrPages: { key: [string, number]; value: OcrPage; indexes: { byBook: string } }
}

/** Thrown when the browser refuses to save because this device is out of space. */
export class StorageFullError extends Error {
  constructor() {
    super(STORAGE_FULL_MESSAGE)
    this.name = 'StorageFullError'
  }
}

export const STORAGE_FULL_MESSAGE =
  "Not enough space on this device. Remove a book you've finished from your library to make room."

function isQuotaError(e: unknown): boolean {
  const err = e as { name?: string; inner?: { name?: string } } | null
  return err?.name === 'QuotaExceededError' || err?.inner?.name === 'QuotaExceededError'
}

/** Runs a write and turns the browser's quota error into StorageFullError. */
async function guarded<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (e) {
    if (isQuotaError(e)) throw new StorageFullError()
    throw e
  }
}

let dbPromise: Promise<IDBPDatabase<ReaderDB>> | null = null

// A new version of the site upgrades the database, and the browser waits for every other tab to let go of the old
// one first: with no word, every read and write in this tab waits too. Tabs running this code let go when asked
// (blocking); a tab of an older site may not, so the reader is told to close or reload it (blocked).
let blocked = false
const blockedListeners = new Set<(blocked: boolean) => void>()
function setBlocked(next: boolean) {
  if (next === blocked) return
  blocked = next
  blockedListeners.forEach((l) => l(blocked))
}

/** Tells `listener` whenever the database is (or no longer is) waiting for another tab of the site to close. */
export function onStorageBlocked(listener: (blocked: boolean) => void): () => void {
  blockedListeners.add(listener)
  listener(blocked)
  return () => blockedListeners.delete(listener)
}

function db() {
  if (dbPromise) return dbPromise
  const opening = openDB<ReaderDB>('chess-ebook-reader', 3, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('books', { keyPath: 'hash' })
        const diagrams = d.createObjectStore('diagrams', { keyPath: 'id' })
        diagrams.createIndex('byBook', 'bookHash')
      }
      if (oldVersion < 2) d.createObjectStore('puzzles', { keyPath: 'bookHash' })
      if (oldVersion < 3) d.createObjectStore('ocrPages', { keyPath: ['bookHash', 'page'] }).createIndex('byBook', 'bookHash')
    },
    blocked: () => setBlocked(true),
    // A newer version of the site, in another tab, needs the database: close it here (opened again on next use).
    blocking: () => {
      if (dbPromise === opening) dbPromise = null
      opening.then((d) => d.close())
    },
    terminated: () => {
      if (dbPromise === opening) dbPromise = null
    },
  })
  dbPromise = opening
  opening.then(() => setBlocked(false), () => {
    if (dbPromise === opening) dbPromise = null
  })
  return opening
}

export async function hashFile(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function listBooks(): Promise<BookSummary[]> {
  const all = await (await db()).getAll('books')
  return all
    .map(({ file: _file, ...rest }) => rest)
    .sort((a, b) => b.openedAt - a.openedAt)
}

export async function getBook(hash: string) {
  return (await db()).get('books', hash)
}

export async function putBook(book: BookRecord) {
  await guarded(async () => (await db()).put('books', book))
}

export async function updateBook(hash: string, patch: Partial<BookRecord>) {
  // One transaction, so concurrent updates (reading progress, processing progress) don't overwrite each other.
  const tx = (await db()).transaction('books', 'readwrite')
  const book = await tx.store.get(hash)
  if (book) await tx.store.put({ ...book, ...patch })
  await tx.done
}

export async function deleteBook(hash: string) {
  const d = await db()
  const tx = d.transaction(['books', 'diagrams', 'puzzles', 'ocrPages'], 'readwrite')
  await tx.objectStore('books').delete(hash)
  await tx.objectStore('puzzles').delete(hash)
  for (const name of ['diagrams', 'ocrPages'] as const) {
    const store = tx.objectStore(name)
    const keys = await store.index('byBook').getAllKeys(hash)
    await Promise.all(keys.map((key) => store.delete(key)))
  }
  await tx.done
}

export async function listOcrPages(bookHash: string): Promise<OcrPage[]> {
  return (await db()).getAllFromIndex('ocrPages', 'byBook', bookHash)
}

export async function putOcrPage(page: OcrPage) {
  await guarded(async () => {
    const tx = (await db()).transaction(['books', 'ocrPages'], 'readwrite')
    if (await tx.objectStore('books').getKey(page.bookHash)) await tx.objectStore('ocrPages').put(page)
    await tx.done
  })
}

export async function listDiagrams(bookHash: string): Promise<Diagram[]> {
  return (await db()).getAllFromIndex('diagrams', 'byBook', bookHash)
}

export async function putDiagram(diagram: Diagram) {
  await guarded(async () => (await db()).put('diagrams', diagram))
}

export async function deleteDiagram(id: string) {
  await (await db()).delete('diagrams', id)
}

export async function getPuzzleProgress(bookHash: string): Promise<PuzzleProgress> {
  return (await (await db()).get('puzzles', bookHash)) ?? { bookHash, records: {} }
}

export async function putPuzzleProgress(progress: PuzzleProgress) {
  await guarded(async () => (await db()).put('puzzles', progress))
}
