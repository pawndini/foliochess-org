import { useRef } from 'react'

export function useAnalysisToggle(open: boolean, onToggle: () => void) {
  // The control moves between the toolbar and the panel. Keep keyboard focus on it.
  const restoreFocus = useRef(false)
  return (
    <button
      ref={(button) => {
        if (button && restoreFocus.current) {
          restoreFocus.current = false
          button.focus()
        }
      }}
      type="button"
      role="switch"
      aria-label="Analysis Window"
      aria-checked={open}
      className={`switch analysis-window-switch${open ? ' on' : ''}`}
      title={open ? 'Hide analysis window' : 'Open analysis window'}
      onClick={() => {
        restoreFocus.current = true
        onToggle()
      }}
    >
      <span className="switch-track"><span className="switch-knob" /></span>
      <span className="analysis-window-label">Analysis Window</span>
    </button>
  )
}
