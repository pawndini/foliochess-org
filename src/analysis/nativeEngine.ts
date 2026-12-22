export type NativeEngineMessage = { line: string } | { error: string }

export interface EngineTransport {
  send(command: string): void
  terminate(): void
}

declare global {
  interface Window {
    folioChessEngine?: {
      openMenu?(x: number, y: number): void
      selected(): string | null
      onSelection(callback: (name: string | null) => void): () => void
      start(callback: (message: NativeEngineMessage) => void): EngineTransport
    }
  }
}

export const nativeEngine = typeof window === 'undefined' ? undefined : window.folioChessEngine
