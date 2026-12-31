import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchDocks, type DockRegistration } from '../controllers/dockController'
import { fetchDockSummary } from '../controllers/dockGitController'
import { dockDisplayName } from '../docks/dockDisplay'

type ViewerDock = { name: string; linkedWorktree: boolean; title: string }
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
  const [linked, setLinked] = useState<ReadonlySet<string>>(() => new Set())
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
        linkedWorktree: !!dock && linked.has(dock.path),
        title: dock ? `${dock.id}\n${cwd}` : cwd,
      })
    }
    return { labels, paths }
  }, [directories, bindings, linked])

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
        if (!signal.aborted && result.kind === 'ok' && result.value.linkedWorktree) {
          setLinked(previous => new Set(previous).add(path))
        }
      })
    }
  }, [labels, paths])

  return labels
}
