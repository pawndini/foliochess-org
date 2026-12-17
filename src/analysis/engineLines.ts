// The engine on an analysis board's position, and its lines as moves: shared by the analysis window and the puzzle
// board (src/analysis/EngineBox.tsx shows them).
import { useEffect, useState } from 'react'
import { Chess, type Square } from 'chess.js'
import type { EngineLine } from './engine'
import { sharedEngine, useEngineFailure, useEngineOn, useEngineSelection } from './engineState'

/** The engine's best lines for `fen`, while `active` and the reader has the engine on. A new position, the engine
 *  turned off, or the caller going away stops the search for the old one. */
export function useEngineLines(fen: string, active: boolean): { on: boolean; lines: EngineLine[]; depth: number } {
  const on = useEngineOn()
  const selection = useEngineSelection()
  const failure = useEngineFailure()
  const [result, setResult] = useState<{ fen: string; selection: typeof selection; lines: EngineLine[]; depth: number } | null>(null)
  useEffect(() => {
    if (!active || !on || gameOver(fen)) return
    const engine = sharedEngine()
    if (!engine) return
    engine.analyze(fen, (lines, depth) => setResult({ fen, selection, lines, depth }))
    return () => engine.stop()
  }, [fen, active, on, selection])
  // (Lines from an earlier position, or from before the engine was turned off, are never shown.)
  const live = on && active && !failure && result?.fen === fen && result.selection === selection ? result : null
  return { on, lines: live?.lines ?? [], depth: live?.depth ?? 0 }
}

function gameOver(fen: string): boolean {
  try {
    return new Chess(fen).isGameOver()
  } catch {
    return true
  }
}

/** Moves numbered from a position: "12.", "e4", "", "e5" or "12…", "e5" as { label, san } pairs. */
export function numbered(fen: string, sans: string[]): { label: string; san: string }[] {
  const [, turn, , , , full] = fen.split(' ')
  let n = Number(full) || 1
  let white = turn !== 'b'
  return sans.map((san, i) => {
    const label = white ? `${n}.` : i === 0 ? `${n}…` : ''
    if (!white) n++
    white = !white
    return { label, san }
  })
}

/** An engine line (UCI moves) in SAN from `fen`, up to its first move that can't be played. */
export function pvSan(fen: string, pv: string[], max = 12): string[] {
  const g = new Chess(fen)
  const out: string[] = []
  for (const uci of pv.slice(0, max)) {
    try {
      out.push(g.move({ from: uci.slice(0, 2) as Square, to: uci.slice(2, 4) as Square, promotion: uci[4] as 'q' | undefined }).san)
    } catch {
      break
    }
  }
  return out
}

/** The engine's best move as a board arrow, or none. */
export function bestArrow(lines: EngineLine[]) {
  const uci = lines[0]?.pv[0]
  return uci ? [{ startSquare: uci.slice(0, 2), endSquare: uci.slice(2, 4), color: 'rgba(0,48,136,.7)' }] : []
}
