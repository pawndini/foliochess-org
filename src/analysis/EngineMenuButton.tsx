import { nativeEngine } from './nativeEngine'

export function EngineMenuButton() {
  return <button type="button" className="engine-menu-button" aria-haspopup="menu" onClick={(e) => {
    const box = e.currentTarget.getBoundingClientRect()
    nativeEngine?.openMenu?.(Math.round(box.left), Math.round(box.bottom))
  }}>Engine ▾</button>
}
