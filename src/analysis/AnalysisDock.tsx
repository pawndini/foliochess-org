import type { ReactNode } from 'react'

export function AnalysisDock({ toggle, children }: { toggle?: ReactNode; children: ReactNode }) {
  return (
    <aside className="panel" aria-label="Analysis">
      {toggle && <header className="analysis-window-bar">{toggle}</header>}
      {children}
    </aside>
  )
}
