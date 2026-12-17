// Whether Stockfish is on: the reader's own choice, one for the whole app. Off until the reader turns it on (the
// engine is a spoiler), then on for every move, diagram, game and book until they turn it off; remembered across
// visits. Opening a position, stepping through moves or a board being set up never changes it: only setEngineOn,
// from the engine switch, does.
import { useSyncExternalStore } from 'react'
import { Engine } from './engine'
import { nativeEngine } from './nativeEngine'

// v3: an explicit choice only. Older keys (v1 defaulted to on; v2 was written on every panel) are not read.
const KEY = 'analysis.engine.v3'

const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

let on = read()
let engine: Engine | null = null
let selection = { name: nativeEngine?.selected() ?? null }
let failure: string | null = null
const listeners = new Set<() => void>()

function resetEngine() {
  engine?.terminate()
  engine = null
  failure = null
}

nativeEngine?.onSelection(name => {
  resetEngine()
  selection = { name }
  listeners.forEach(listener => listener())
})

function apply(next: boolean) {
  if (next === on) return
  on = next
  // Off: drop the worker, and with it any search running or waiting to start.
  if (!on) resetEngine()
  listeners.forEach((l) => l())
}

/** Turns the engine on or off; only the engine switch calls this. */
export function setEngineOn(next: boolean) {
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off')
  } catch {
    // Storage blocked: the choice still holds for this visit.
  }
  apply(next)
}

export function isEngineOn(): boolean {
  return on
}

/** The one engine for the whole app, started (and downloaded) on first use; null while the engine is off. */
export function sharedEngine(): Engine | null {
  if (!on) return null
  return (engine ??= new Engine(3, selection.name ? nativeEngine?.start : undefined, message => {
    failure = message
    listeners.forEach(listener => listener())
  }))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// The same choice in every tab.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) apply(e.newValue === 'on')
  })
}

/** The reader's engine choice, for components; they re-render when it changes. */
export function useEngineOn(): boolean {
  return useSyncExternalStore(subscribe, isEngineOn)
}

export function useEngineSelection() {
  return useSyncExternalStore(subscribe, () => selection)
}

export function useEngineFailure() {
  return useSyncExternalStore(subscribe, () => failure)
}
