import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { describeDockFailure, fetchDocks, type DockList, type DockRegistration } from '../controllers/dockController'
import { fetchDockOverview, fetchDockSummary, type DockSummary } from '../controllers/dockGitController'
import type { DockWatchEntry } from './dockWatch'

type Progress =
  | { kind: 'registry' }
  | { kind: 'loading'; loaded: number }
  | { kind: 'ready' }
  | { kind: 'failed'; source: 'list' | 'overview'; message: string }

type Update = { generation: number; running: boolean }

export function useDockCatalog(active: boolean, editing: boolean, watch: DockWatchEntry[]) {
  const [list, setList] = useState<DockList | null>(null)
  const [summaries, setSummaries] = useState<ReadonlyMap<string, DockSummary>>(() => new Map())
  const [progress, setProgress] = useState<Progress>({ kind: 'registry' })
  const load = useRef<{ controller: AbortController; updates: Map<string, Update> } | null>(null)

  async function refresh(registry?: DockList) {
    load.current?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    const updates = new Map<string, Update>()
    for (const { dock, generation } of watch) {
      updates.set(dock, { generation, running: false })
    }
    load.current = { controller, updates }
    if (!registry) {
      setProgress({ kind: 'registry' })
      const result = await fetchDocks()
      if (signal.aborted) return
      if (result.kind !== 'ok') {
        setProgress({ kind: 'failed', source: 'list', message: describeDockFailure(result, '列表读取') })
        return
      }
      registry = result
    }
    setList(registry)
    const { docks } = registry
    setSummaries(previous => {
      // 来源变更时，旧摘要的目标分支与合入状态不能配上新的来源 Dock 名称。
      const reusable = (dock: DockRegistration) => {
        const summary = previous.get(dock.path)
        if (summary?.linkedWorktree && summary.sourceDockId !== dock.sourceDockId) return
        return summary
      }
      if (!previous.size || (previous.size === docks.length && docks.every(reusable))) return previous
      const retained = new Map<string, DockSummary>()
      docks.forEach(dock => {
        const summary = reusable(dock)
        if (summary) retained.set(dock.path, summary)
      })
      return retained
    })
    let offset = 0
    while (offset < docks.length) {
      setProgress({ kind: 'loading', loaded: offset })
      const result = await fetchDockOverview(offset, signal)
      if (signal.aborted) return
      if (result.kind !== 'ok') {
        setProgress({ kind: 'failed', source: 'overview', message: result.kind === 'rejected'
          ? result.message : '无法读取 Dock 状态，请刷新页面。' })
        return
      }
      const batch = result.value
      // 另一台设备可能在两批之间改动登记顺序，不能把错位的结果拼进当前列表。
      if (!batch.length || batch.some((summary, i) => summary.path !== docks[offset + i]?.path)) {
        setProgress({ kind: 'failed', source: 'overview', message: 'Dock 登记列表已变化，请刷新页面。' })
        return
      }
      setSummaries(previous => {
        const next = new Map(previous)
        for (const summary of batch) next.set(summary.path, summary)
        return next
      })
      offset += batch.length
    }
    setProgress({ kind: 'ready' })
  }

  const enter = useEffectEvent(() => {
    if (!editing) void refresh()
  })
  useEffect(() => {
    if (!active) return
    enter()
    return () => {
      load.current?.controller.abort()
      load.current = null
    }
  }, [active])

  async function updateSummary(path: string, update: Update, signal: AbortSignal) {
    update.running = true
    for (;;) {
      const generation = update.generation
      const result = await fetchDockSummary(path, signal)
      if (signal.aborted) return
      setSummaries(previous => {
        const current = previous.get(path)!
        const summary = result.kind === 'ok' ? result.value : {
          ...current, error: result.kind === 'rejected' ? result.message : '无法读取 Dock 状态，请刷新页面。',
        }
        return new Map(previous).set(path, summary)
      })
      // 同一 Dock 请求期间的多次写入只补读一次，不阻塞其他 Dock。
      if (generation === update.generation) break
    }
    update.running = false
  }

  const onChange = useEffectEvent(() => {
    if (!load.current) return
    const { controller, updates } = load.current
    for (const { dock, generation } of watch) {
      if (!summaries.has(dock)) continue
      let update = updates.get(dock)
      if (generation === (update?.generation ?? 0)) continue
      if (!update) {
        update = { generation, running: false }
        updates.set(dock, update)
      } else {
        update.generation = generation
      }
      if (!update.running) void updateSummary(dock, update, controller.signal)
    }
  })
  useEffect(() => {
    if (active && !editing && progress.kind === 'ready') onChange()
  }, [active, editing, progress.kind, watch])

  return { list, setList, summaries, progress, refresh }
}
