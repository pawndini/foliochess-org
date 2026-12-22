import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const HOLD_DELAY = 180
const RAMP_SECONDS = 1.6
const START_RATE = 4
const MAX_RATE = 32

type Direction = 1 | -1
type Source = 'pointer' | 'keyboard'
interface Hold {
  source: Source
  direction: Direction
  first: number
  page: number
  frame: number
}

/** Distance along a smooth speed ramp, measured from time rather than repeat events or frames. */
function pagesDuringHold(ms: number) {
  const seconds = Math.max(0, (ms - HOLD_DELAY) / 1000)
  const progress = Math.min(seconds / RAMP_SECONDS, 1)
  // Integral of smoothstep (3x² − 2x³), followed by constant speed after the ramp.
  const acceleration = RAMP_SECONDS * (progress ** 3 - 0.5 * progress ** 4) + Math.max(0, seconds - RAMP_SECONDS)
  return Math.floor(START_RATE * seconds + (MAX_RATE - START_RATE) * acceleration)
}

export function PageNavigation({ current, total, onNavigate }: {
  current: number
  total: number
  onNavigate: (page: number) => void
}) {
  const [entry, setEntry] = useState<string | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const hold = useRef<Hold | null>(null)
  const navigate = useRef(onNavigate)
  useLayoutEffect(() => { navigate.current = onNavigate }, [onNavigate])

  const finish = useCallback((source?: Source, direction?: Direction) => {
    const active = hold.current
    if (!active || (source && active.source !== source) || (direction && active.direction !== direction)) return
    hold.current = null
    cancelAnimationFrame(active.frame)
    setPreview(null)
    // Loading intermediate pages while the control repeats can interrupt the number animation.
    navigate.current(active.page)
  }, [])

  useEffect(() => {
    const blur = () => finish()
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('blur', blur)
      if (hold.current) cancelAnimationFrame(hold.current.frame)
    }
  }, [finish])

  const clamp = (page: number) => Math.min(total, Math.max(1, page))
  function start(direction: Direction, source: Source) {
    if (hold.current) return
    const first = clamp(current + direction)
    if (first === current) return
    const active: Hold = { source, direction, first, page: first, frame: 0 }
    hold.current = active
    setEntry(null)
    setPreview(first)
    const started = performance.now()
    function update(now: number) {
      const page = clamp(active.first + direction * pagesDuringHold(now - started))
      if (page !== active.page) {
        active.page = page
        setPreview(page)
      }
      if (page !== (direction === 1 ? total : 1)) active.frame = requestAnimationFrame(update)
    }
    active.frame = requestAnimationFrame(update)
  }

  return (
    <form className="pdf-page-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (hold.current) return
        onNavigate(Number(entry ?? current))
        setEntry(null)
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) finish()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        if (!e.repeat) start(e.key === 'ArrowUp' ? 1 : -1, 'keyboard')
      }}
      onKeyUp={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        finish('keyboard', e.key === 'ArrowUp' ? 1 : -1)
      }}>
      <label>Page <input aria-label="Page number" title="Enter a page number and press Enter" type="number" min="1" max={total} required
        value={preview ?? entry ?? current} onChange={(e) => setEntry(e.target.value)} /></label>
      <div className="pdf-page-arrows" role="group" aria-label="Step through pages">
        {([1, -1] as const).map((direction) => {
          const label = direction === 1 ? 'Next page' : 'Previous page'
          return <button key={direction} type="button" aria-label={label} title={label}
            disabled={current === (direction === 1 ? total : 1)}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary) return
              e.currentTarget.setPointerCapture(e.pointerId)
              start(direction, 'pointer')
            }}
            onPointerUp={() => finish('pointer', direction)}
            onPointerCancel={() => finish('pointer', direction)}
            onLostPointerCapture={() => finish('pointer', direction)}
            onClick={(e) => {
              // Clicks from keyboard activation or assistive software have no pointer event.
              if (e.detail !== 0 || hold.current) return
              setEntry(null)
              onNavigate(clamp(current + direction))
            }}>{direction === 1 ? '▴' : '▾'}</button>
        })}
      </div>
      <span className="muted">/ {total}</span>
    </form>
  )
}
