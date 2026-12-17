import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { Chess, Square } from 'chess.js'
import type { ChessboardOptions } from 'react-chessboard'
import './destinationClick.css'

const FLASH_MS = 640

export function useDestinationClick(fen: string) {
  const [flash, setFlash] = useState<{ fen: string; squares: Square[]; repeat: number } | null>(null)
  const active = flash?.fen === fen ? flash : null
  const clearFlash = useCallback(() => setFlash(null), [])

  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(clearFlash, FLASH_MS)
    return () => clearTimeout(timer)
  }, [flash, clearFlash])

  function clickDestination(game: Chess, to: Square, move: (from: Square, to: Square) => void) {
    // Promotion yields several legal moves from one source. The board's move handler opens the chooser.
    const sources = [...new Set(game.moves({ verbose: true }).filter((m) => m.to === to).map((m) => m.from))]
    if (sources.length === 1) {
      clearFlash()
      move(sources[0], to)
    } else if (sources.length > 1) {
      setFlash((previous) => ({ fen, squares: sources, repeat: (previous?.repeat ?? 0) + 1 }))
    } else {
      clearFlash()
    }
  }

  function flashingSquares(styles: Record<string, CSSProperties>): ChessboardOptions['squareRenderer'] {
    if (!active) return undefined
    return ({ square, children }) => (
      <div style={{ width: '100%', height: '100%', ...styles[square] }}>
        {children}
        {active.squares.includes(square as Square) && (
          <span key={active.repeat} className="board-destination-flash" aria-hidden="true" />
        )}
      </div>
    )
  }

  return { clickDestination, clearFlash, flashingSquares, isFlashing: !!active }
}
