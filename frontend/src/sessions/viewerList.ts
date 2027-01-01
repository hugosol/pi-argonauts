import type { SessionTarget } from '../controllers/agentController'
import type { SessionState, SessionView } from './sessionFeed'
import type { ViewerItem } from './viewerItem'

export type ViewerRow = {
  target: SessionTarget
  name: string
  cwd?: string
  state: SessionState | 'syncing' | 'offline'
  entered: number
}

export type ViewerSection = { label: string; rows: ViewerRow[] }

// Keep the local transition order even when the mobile sheet or the viewer is closed.
// Never reorder the shared entries: they determine initial selection and removal neighbors.
export function createViewerList() {
  let previous = new Map<SessionTarget, ViewerRow>()
  let sequence = 0
  let sections: ViewerSection[] = []

  return (items: ViewerItem[], sessions: SessionView[]) => {
    if (!items.length && !previous.size) return sections
    const registered = new Map(sessions.map(session => [`${session.harness}:${session.sessionId}`, session]))
    const current = new Map<SessionTarget, ViewerRow>()
    const entered = ++sequence
    let changed = items.length !== previous.size
    for (const { target, entry } of items) {
      const session = registered.get(`${target.harness}:${target.sessionId}`)
      const state = session?.online ? session.state ?? 'syncing' : 'offline'
      const name = session?.displayName ?? target.displayName
      const cwd = session?.cwd ?? entry.historyCwd
      const old = previous.get(target)
      if (old && old.state === state && old.name === name && old.cwd === cwd) {
        current.set(target, old)
      } else {
        changed = true
        current.set(target, { target, name, cwd, state, entered: old?.state === state ? old.entered : entered })
      }
    }
    if (!changed) return sections
    previous = current
    const buckets: Record<ViewerRow['state'], ViewerRow[]> = {
      'awaiting-input': [], idle: [], syncing: [], working: [], offline: [],
    }
    for (const row of current.values()) buckets[row.state].push(row)
    const recent = (a: ViewerRow, b: ViewerRow) => b.entered - a.entered
    const waiting = buckets['awaiting-input'].sort(recent)
    sections = [
      { label: '空闲 / 等待输入', rows: waiting.concat(buckets.idle.sort(recent), buckets.syncing) },
      { label: '工作中', rows: buckets.working.sort(recent) },
      { label: '未接入', rows: buckets.offline },
    ].filter(section => section.rows.length)
    return sections
  }
}
