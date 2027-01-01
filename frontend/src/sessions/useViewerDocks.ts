import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchDocks, type DockRegistration } from '../controllers/dockController'
import { fetchDockSummary } from '../controllers/dockGitController'
import { dockDisplayName, dockKind, type DockKind } from '../docks/dockDisplay'

type ViewerDock = { name: string; kind?: DockKind; title: string }
type Binding = { id: string; path: string; name: string }

function directoryKey(value: string) {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function indexDocks(docks: readonly DockRegistration[]) {
  const bindings = new Map<string, Binding | null>()
  const counts = new Map<string, number>()
  for (const { id, path } of docks) {
    const name = dockDisplayName(id)
    counts.set(name, (counts.get(name) ?? 0) + 1)
    const key = directoryKey(path)
    bindings.set(key, bindings.has(key) ? null : { id, path, name })
  }
  for (const dock of bindings.values()) {
    if (dock && counts.get(dock.name) !== 1) dock.name = dock.id
  }
  return bindings
}

export function useViewerDocks(directories: readonly string[]): ReadonlyMap<string, ViewerDock> {
  const [bindings, setBindings] = useState<ReadonlyMap<string, Binding | null>>()
  const [kinds, setKinds] = useState<ReadonlyMap<string, DockKind>>(() => new Map())
  const load = useRef<{ controller: AbortController; requested: Set<string> } | null>(null)

  useEffect(() => () => {
    load.current?.controller.abort()
    load.current = null
  }, [])

  const { labels, paths } = useMemo(() => {
    const labels = new Map<string, ViewerDock>()
    const paths = new Set<string>()
    for (const cwd of directories) {
      if (labels.has(cwd)) continue
      const dock = bindings?.get(directoryKey(cwd))
      if (dock) paths.add(dock.path)
      labels.set(cwd, {
        name: dock?.name ?? dockDisplayName(cwd),
        kind: dock ? kinds.get(dock.path) ?? 'unknown' : undefined,
        title: dock ? `${dock.id}\n${cwd}` : cwd,
      })
    }
    return { labels, paths }
  }, [directories, bindings, kinds])

  useEffect(() => {
    if (!labels.size) return
    if (!load.current) {
      const controller = new AbortController()
      load.current = { controller, requested: new Set() }
      // 跳过同一次提交中被 StrictMode 卸载的实例。
      queueMicrotask(async () => {
        if (controller.signal.aborted) return
        const result = await fetchDocks()
        if (!controller.signal.aborted && result.kind === 'ok') setBindings(indexDocks(result.docks))
      })
      return
    }
    const { controller: { signal }, requested } = load.current
    for (const path of paths) {
      if (requested.has(path)) continue
      requested.add(path)
      void fetchDockSummary(path, signal).then(result => {
        if (signal.aborted || result.kind !== 'ok') return
        const kind = dockKind(result.value)
        if (kind !== 'unknown') setKinds(previous => new Map(previous).set(path, kind))
      })
    }
  }, [labels, paths])

  return labels
}
