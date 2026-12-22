// One PDF page: canvas, diagram hit-boxes, and the drag-a-box selector.
import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from './pdf'
import type { Diagram, NormRect } from '../chess/types'

interface Props {
  doc: PDFDocumentProxy
  pageNumber: number
  /** CSS width of the page in pixels. */
  width: number
  /** Height / width of the page (from the first page until this one loads). */
  aspect: number
  diagrams: Diagram[]
  activeId: string | null
  selecting: boolean
  busyRect: NormRect | null
  onSelect: (page: PDFPageProxy, rect: NormRect) => void
  onOpen: (diagram: Diagram) => void
  /** The page's invisible, selectable text (built by the reader, moves already linked). */
  textLayer?: HTMLDivElement
}

const DOUBLE_TAP_MS = 350

export function PageView(props: Props) {
  const { doc, pageNumber, width, selecting } = props
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [near, setNear] = useState(false)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const lastTap = useRef<{ id: string; t: number } | null>(null)
  const textHost = useRef<HTMLDivElement>(null)

  const aspect = page ? page.view[3] / page.view[2] : props.aspect
  const height = Math.round(width * aspect)

  // Load and render only pages near the viewport. "Near" is measured against the reading area that scrolls: a margin
  // on the window would be cut off at that area's edge, so a page would load only once it showed.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const io = new IntersectionObserver(
      ([entry]) => setNear(entry.isIntersecting),
      { root: scrollingAncestor(el), rootMargin: '150% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [pageNumber])

  useEffect(() => {
    if (!near || page) return
    let cancelled = false
    doc.getPage(pageNumber).then((p) => !cancelled && setPage(p))
    return () => {
      cancelled = true
    }
  }, [near, page, doc, pageNumber])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!near || !page || !canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 3)
    const base = page.getViewport({ scale: 1 })
    const vp = page.getViewport({ scale: (width / base.width) * dpr })
    // Draw off screen and swap the picture in when it's done, so a resize (zoom, or dragging the panel
    // divider) shows the old picture stretched instead of a blank page. A page already drawn waits for
    // the width to settle, so a drag doesn't start a render on every step.
    let task: ReturnType<PDFPageProxy['render']> | undefined
    const draw = () => {
      const off = document.createElement('canvas')
      off.width = Math.floor(vp.width)
      off.height = Math.floor(vp.height)
      task = page.render({ canvas: off, canvasContext: off.getContext('2d')!, viewport: vp })
      task.promise
        .then(() => {
          canvas.width = off.width
          canvas.height = off.height
          canvas.getContext('2d')!.drawImage(off, 0, 0)
          canvas.dataset.drawn = '1'
        })
        .catch(() => {})
    }
    const wait = canvas.dataset.drawn ? window.setTimeout(draw, 150) : (draw(), undefined)
    return () => {
      window.clearTimeout(wait)
      task?.cancel()
    }
  }, [near, page, width])

  // Show the text layer while the page is near the view (the same nodes move in and out).
  useEffect(() => {
    const host = textHost.current
    const layer = props.textLayer
    if (!near || !host || !layer) return
    host.replaceChildren(layer)
    return () => layer.remove()
  }, [near, props.textLayer])

  function toNorm(e: React.PointerEvent) {
    const r = wrapRef.current!.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    if (!selecting || !page) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = toNorm(e)
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!drag) return
    const p = toNorm(e)
    setDrag({ ...drag, x1: p.x, y1: p.y })
  }
  function onPointerUp() {
    if (!drag || !page) return
    const rect = normRect(drag)
    setDrag(null)
    // Ignore accidental taps: a diagram is at least ~8% of the page width.
    if (rect.w * width > 40 && rect.h * height > 40) props.onSelect(page, rect)
  }

  function onHitTap(d: Diagram) {
    const now = performance.now()
    if (lastTap.current?.id === d.id && now - lastTap.current.t < DOUBLE_TAP_MS) {
      lastTap.current = null
      props.onOpen(d)
    } else {
      lastTap.current = { id: d.id, t: now }
    }
  }

  return (
    <div
      ref={wrapRef}
      className={`page${selecting ? ' selecting' : ''}`}
      style={{ width, height, '--pw': `${width}px` } as React.CSSProperties}
      data-page={pageNumber}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {near ? <canvas ref={canvasRef} style={{ width, height }} /> : null}
      {near && <div className="text-host" ref={textHost} />}
      {!page && <div className="page-loading">Page {pageNumber}</div>}
      {props.diagrams.map((d) => (
        <button
          key={d.id}
          className={`hitbox${d.id === props.activeId ? ' active' : ''}${d.minConfidence < 0.7 && !d.corrected ? ' doubtful' : ''}`}
          style={pos(d.rect)}
          aria-label={`Diagram on page ${pageNumber}. Double-tap to analyze.`}
          title="Double-tap to analyze"
          onPointerUp={(e) => {
            if (selecting) return
            e.stopPropagation()
            onHitTap(d)
          }}
          onKeyDown={(e) => e.key === 'Enter' && props.onOpen(d)}
        />
      ))}
      {props.busyRect && <div className="selection busy" style={pos(props.busyRect)}>Reading…</div>}
      {drag && <div className="selection" style={pos(normRect(drag))} />}
    </div>
  )
}

function normRect(d: { x0: number; y0: number; x1: number; y1: number }): NormRect {
  return { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) }
}

function pos(r: NormRect): React.CSSProperties {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }
}

/** The nearest ancestor that scrolls its content (the reader's page list), or null for the window. */
function scrollingAncestor(el: Element): Element | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  return null
}
