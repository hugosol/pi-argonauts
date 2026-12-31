import { useEffect, useReducer } from 'react'
import { fetchDockOverview, type DockSummary } from '../controllers/dockGitController'
import type { DockRegistration } from '../controllers/dockController'

// Registration objects only live for one immutable registry response. A rebind, even
// to a previously seen path, cannot inherit a stale symbol from the last response.
const symbols = new WeakMap<DockRegistration, DockSummary>()

export function useDockSymbols(docks: readonly DockRegistration[] | null, open: boolean) {
  const [, update] = useReducer(value => value + 1, 0)
  useEffect(() => {
    if (!open || !docks?.length) return
    const controller = new AbortController()
    const { signal } = controller
    const remaining = new Map<string, DockRegistration>()
    for (const dock of docks) {
      if (!symbols.has(dock)) remaining.set(dock.path, dock)
    }
    async function read() {
      let offset = 0
      while (remaining.size) {
        const result = await fetchDockOverview(offset, signal)
        if (signal.aborted || result.kind !== 'ok' || !result.value.length) return
        // Offsets refer to the full registry, not the filtered options in this picker.
        let changed = false
        for (const summary of result.value) {
          const dock = remaining.get(summary.path)
          if (!dock) continue
          if (!summary.error) {
            symbols.set(dock, summary)
            changed = true
          }
          remaining.delete(summary.path)
        }
        offset += result.value.length
        if (changed) update()
      }
    }
    void read()
    return () => controller.abort()
  }, [docks, open])
  return symbols
}
