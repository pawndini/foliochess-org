import { createRoot } from 'react-dom/client'
import { PuzzleBook } from '../../src/puzzles/PuzzleBook'

export function showPuzzle(container: HTMLElement, key: string, fen: string, san: string) {
  const [placement, side] = fen.split(' ')
  const diagram = {
    id: key, bookHash: key, page: 1, img: '',
    rect: { x: 0, y: 0, w: 1, h: 1 },
    placement, orientation: 'white' as const, sideToMove: side === 'b' ? 'b' as const : 'w' as const,
    minConfidence: 1, confidences: [], corrected: false, createdAt: 0, updatedAt: 0,
  }
  createRoot(container).render(
    <PuzzleBook
      bookHash={key}
      puzzles={[{ id: key, diagram, page: 1, index: 1, solution: { startFen: fen, sans: [san], text: san } }]}
      busy={null}
      onShowInBook={() => {}}
    />,
  )
}
