// The engine's part of an analysis board, shared by the analysis window and the puzzle board: the switch, the score
// and depth, and the best lines, the first move of each playable with a click. (useEngineLines, in engineLines.ts,
// runs the app's one engine on a position while the reader has it on.)
import type { ReactNode } from 'react'
import { formatScore, type EngineLine } from './engine'
import { setEngineOn, useEngineFailure, useEngineSelection } from './engineState'
import { nativeEngine } from './nativeEngine'
import { numbered, pvSan } from './engineLines'
import './analysis.css'

export function EngineBox({ fen, on, lines, depth, onPlay, children }: {
  fen: string
  on: boolean
  lines: EngineLine[]
  depth: number
  onPlay: (san: string) => void
  children?: ReactNode
}) {
  const best = lines[0]
  const { name } = useEngineSelection()
  const failure = useEngineFailure()
  const engineLocation = name ? 'local engine' : nativeEngine ? 'bundled engine' : 'in local browser'
  return (
    <div className="engine">
      <div className="engine-head">
        <div className="engine-score">{on && best ? formatScore(best) : ''}</div>
        <div className="engine-name">
          <span>{name ?? 'Stockfish 19 lite'}</span>
          <span className="muted small">{on ? (depth ? `depth ${depth} · ${engineLocation}` : engineLocation) : 'off'}</span>
        </div>
        <button
          role="switch"
          aria-checked={on}
          aria-label="Engine"
          className={`switch engine-toggle${on ? ' on' : ''}`}
          onClick={() => setEngineOn(!on)}
        >
          <span>Engine</span>
          <span className="switch-track"><span className="switch-knob" /></span>
        </button>
      </div>
      {on && failure && <div className="warn" role="status">{failure}</div>}
      {on &&
        lines.map((l) => (
          <div key={l.multipv} className="line">
            <span className="score">{formatScore(l)}</span>
            <span className="pv">
              {numbered(fen, pvSan(fen, l.pv)).map((m, i) => (
                <span key={i}>
                  {m.label && <span className="muted">{m.label}</span>}
                  {i === 0 ? (
                    <button className="pv-move" onClick={() => onPlay(m.san)} title="Play this move">{m.san}</button>
                  ) : (
                    <span>{m.san}</span>
                  )}{' '}
                </span>
              ))}
            </span>
          </div>
        ))}
      {children}
    </div>
  )
}
