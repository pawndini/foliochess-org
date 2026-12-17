// UCI analysis using bundled Stockfish or the app's native engine transport.
import type { EngineTransport, NativeEngineMessage } from './nativeEngine'

export interface EngineLine {
  multipv: number
  depth: number
  /** Centipawns from White's point of view (null when it's a mate score). */
  cp: number | null
  /** Moves to mate from White's point of view (positive = White mates). */
  mate: number | null
  pv: string[]
}

export type EngineListener = (lines: EngineLine[], depth: number) => void

export class Engine {
  private transport: EngineTransport
  private ready: Promise<boolean>
  private finishReady!: (ready: boolean) => void
  private startupTimer: ReturnType<typeof setTimeout>
  private closed = false
  private lines = new Map<number, EngineLine>()
  private listener: EngineListener | null = null
  private turn: 'w' | 'b' = 'w'
  private searching = false
  private stopping = false
  private pending: { fen: string; listener: EngineListener; depth: number } | null = null
  /** Counts analyze and stop calls, so that one waiting for the engine to load knows it was overtaken. */
  private calls = 0

  constructor(
    multiPv = 3,
    start = startWorker,
    onFailure: (message: string) => void = console.error,
  ) {
    this.ready = new Promise(resolve => { this.finishReady = resolve })
    const fail = (message: string) => {
      if (this.closed) return
      this.terminate()
      onFailure(message)
    }
    this.transport = start(message => {
      if ('error' in message) {
        fail(message.error)
        return
      }
      const { line } = message
      if (line === 'uciok') {
        this.send(`setoption name MultiPV value ${multiPv}`)
        this.send('isready')
      }
      if (line === 'readyok') {
        clearTimeout(this.startupTimer)
        this.finishReady(true)
      }
      this.onLine(line)
    })
    this.startupTimer = setTimeout(() => fail('The chess engine did not respond to UCI.'), 20_000)
    this.send('uci')
  }

  private send(cmd: string) {
    if (!this.closed) this.transport.send(cmd)
  }

  private onLine(line: string) {
    if (line.startsWith('bestmove')) {
      this.searching = false
      this.stopping = false
      this.startPending()
      return
    }
    if (!this.listener || this.stopping || !line.startsWith('info') || !line.includes(' pv ')) return
    const num = (key: string) => {
      const m = line.match(new RegExp(` ${key} (-?\\d+)`))
      return m ? Number(m[1]) : null
    }
    const depth = num('depth') ?? 0
    const multipv = num('multipv') ?? 1
    const sign = this.turn === 'w' ? 1 : -1
    const cp = num('score cp')
    const mate = num('score mate')
    const pv = line.split(' pv ')[1].trim().split(/\s+/)
    if (multipv === 1) {
      // A new depth for the main line: drop stale secondary lines.
      for (const k of [...this.lines.keys()]) if (k > 1 && (this.lines.get(k)?.depth ?? 0) < depth - 1) this.lines.delete(k)
    }
    this.lines.set(multipv, {
      multipv,
      depth,
      cp: cp === null ? null : cp * sign,
      mate: mate === null ? null : mate * sign,
      pv,
    })
    const sorted = [...this.lines.values()].sort((a, b) => a.multipv - b.multipv)
    this.listener?.(sorted, depth)
  }

  async analyze(fen: string, listener: EngineListener, depth = 22) {
    // A later analyze or stop while the engine is still loading cancels this one.
    const call = ++this.calls
    if (!await this.ready || this.closed || call !== this.calls) return
    this.pending = { fen, listener, depth }
    if (this.searching) this.stopSearch()
    else this.startPending()
  }

  private startPending() {
    if (!this.pending) return
    const { fen, listener, depth } = this.pending
    this.pending = null
    this.listener = listener
    this.lines.clear()
    this.turn = fen.split(' ')[1] === 'b' ? 'b' : 'w'
    this.searching = true
    this.send('ucinewgame')
    this.send(`position fen ${fen}`)
    this.send(`go depth ${depth}`)
  }

  stop() {
    this.calls++
    this.pending = null
    this.listener = null
    this.stopSearch()
  }

  private stopSearch() {
    if (this.searching && !this.stopping) {
      this.stopping = true
      this.send('stop')
    }
  }

  terminate() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.startupTimer)
    this.finishReady(false)
    this.transport.terminate()
  }
}

function startWorker(receive: (message: NativeEngineMessage) => void): EngineTransport {
  const worker = new Worker(`${import.meta.env.BASE_URL}vendor/engine/stockfish.js`)
  worker.addEventListener('message', (event: MessageEvent<string>) => receive({ line: event.data }))
  worker.addEventListener('error', () => receive({ error: 'Could not load bundled Stockfish.' }))
  return {
    send: command => worker.postMessage(command),
    terminate: () => worker.terminate(),
  }
}

export function formatScore(l: EngineLine): string {
  if (l.mate !== null) return `#${l.mate}`
  if (l.cp === null) return ''
  const v = l.cp / 100
  return (v > 0 ? '+' : '') + v.toFixed(2)
}
