import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { cleanNotation, readFigurines } from '../chess/notation'

interface Match {
  page: number
  paragraph: Element
  start: number
  end: number
}

const notation = (text: string) => cleanNotation(readFigurines(text))
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function searchPattern(query: string) {
  const literal = (text: string) => text.split(/\s+/).map(escape).join('\\s+')
  const numbered = /^(\d+)\s*(\.{1,3}|…)\s*(\S.*)$/.exec(query)
  if (!numbered) return literal(query)
  const [, number, dots, rest] = numbered
  const separator = dots === '.' ? '\\.' : '(?:…|\\.\\s*\\.\\s*\\.?)'
  return `(?<!\\d)${number}\\s*${separator}\\s*${literal(rest)}`
}

function findMatches(layers: HTMLDivElement[], query: string): Match[] {
  const literal = new RegExp(searchPattern(query), 'giu')
  // Use the reader's notation conversion for move searches, including piece figurines and check marks.
  const san = /^[\d.\s…]*(?:[KQRBNP♔-♟]?[a-h][a-h1-8]?x?[a-h]?[1-8]|[O0]-[O0](?:-[O0])?)[+#†‡!?]*$/iu.test(query)
  const equivalent = san ? new RegExp(searchPattern(notation(query)), 'giu') : null
  return layers.flatMap((layer, i) => [...layer.children].flatMap((paragraph) => {
    const text = paragraph.textContent ?? ''
    const matches = new Map<number, Match>()
    for (const match of text.matchAll(literal)) {
      matches.set(match.index, { page: i + 1, paragraph, start: match.index, end: match.index + match[0].length })
    }
    if (equivalent) {
      for (const match of notation(text).matchAll(equivalent)) {
        matches.set(match.index, { page: i + 1, paragraph, start: match.index, end: match.index + match[0].length })
      }
    }
    return [...matches.values()].sort((a, b) => a.start - b.start)
  }))
}

function matchRange({ paragraph, start, end }: Match) {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = (node as Text).length
    if (start >= offset && start < offset + length) range.setStart(node, start - offset)
    if (end > offset && end <= offset + length) {
      range.setEnd(node, end - offset)
      return range
    }
    offset += length
  }
  return null
}

export function FindInPdf({ layers, ready, linkRun, scrollRef, onClose }: {
  layers: HTMLDivElement[]
  ready: boolean
  linkRun: number
  scrollRef: RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [])
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), 150)
    return () => window.clearTimeout(timer)
  }, [input])

  const matches = useMemo(() => ready && query ? findMatches(layers, query) : [], [layers, ready, query])
  const hasText = useMemo(() => layers.some((layer) => !!layer.textContent?.trim()), [layers])
  const active = input.trim() === query ? matches[index] : undefined
  useEffect(() => {
    const scroll = scrollRef.current
    if (!active || !scroll) return
    const page = scroll.querySelector(`[data-page="${active.page}"]`)
    if (!page) return
    let frame = 0
    if (!active.paragraph.isConnected) page.scrollIntoView({ block: 'start', inline: 'nearest' })
    const deadline = performance.now() + 2000
    function show() {
      if (!active || !scroll) return
      if (!active.paragraph.isConnected) {
        if (performance.now() < deadline) frame = requestAnimationFrame(show)
        return
      }
      const range = matchRange(active)
      const rect = range?.getBoundingClientRect()
      if (!range || !rect) return
      CSS.highlights?.set('pdf-search', new Highlight(range))
      const viewport = scroll.getBoundingClientRect()
      scroll.scrollTop += rect.top - viewport.top - scroll.clientHeight / 3
      if (rect.left < viewport.left || rect.right > viewport.right) {
        scroll.scrollLeft += rect.left - viewport.left - scroll.clientWidth / 4
      }
    }
    show()
    return () => {
      cancelAnimationFrame(frame)
      CSS.highlights?.delete('pdf-search')
    }
  }, [active, linkRun, scrollRef])

  function next(step: number) {
    if (input.trim() !== query) {
      setQuery(input.trim())
      return
    }
    if (matches.length) setIndex((i) => (i + step + matches.length) % matches.length)
  }

  return (
    <form className="pdf-find" role="search" onSubmit={(e) => { e.preventDefault(); next(1) }}>
      <input
        ref={inputRef}
        type="search"
        aria-label="Find text or notation"
        placeholder="Find text or notation"
        value={input}
        onChange={(e) => { setInput(e.target.value); setIndex(0) }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
          if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); next(-1) }
        }}
      />
      <span role="status">
        {!input.trim() ? '' : !ready ? 'Reading PDF text…' : !hasText ? 'This PDF has no searchable text' : input.trim() !== query ? 'Searching…' :
          active ? `${index + 1} of ${matches.length} · Page ${active.page}` : 'No matches'}
      </span>
      <button type="button" aria-label="Previous match" onClick={() => next(-1)} disabled={matches.length < 2}>↑</button>
      <button type="submit" aria-label="Next match" disabled={matches.length < 2}>↓</button>
      <button type="button" aria-label="Close find" onClick={onClose}>×</button>
    </form>
  )
}
