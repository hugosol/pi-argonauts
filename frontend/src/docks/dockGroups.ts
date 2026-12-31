import type { DockGroup, DockList } from '../controllers/dockController'

// The registry keeps each group contiguous, including after filtering a picker.
export function dockSections<T>(items: readonly T[], groupOf: (item: T) => DockGroup | undefined) {
  const sections: { group: DockGroup | undefined; items: T[] }[] = []
  for (const item of items) {
    const group = groupOf(item)
    const last = sections.at(-1)
    if (last && last.group?.id === group?.id) last.items.push(item)
    else sections.push({ group, items: [item] })
  }
  return sections
}

export function orderedSections<T>(list: DockList, visible: T[], groupOf: (item: T) => DockGroup | undefined, searching: boolean) {
  type Section = { group: DockGroup | undefined; items: T[]; total?: number }
  const sections: Section[] = dockSections(visible, groupOf)
  if (searching) return sections
  const byId = new Map(sections.map(section => [section.group?.id ?? null, section]))
  // A batch can end mid-group. A later group with no summaries yet is not empty.
  const totals = visible.length !== list.docks.length ? new Map<string | null, number>() : null
  if (totals) {
    for (const { groupId } of list.docks) totals.set(groupId, (totals.get(groupId) ?? 0) + 1)
  }
  const groups = new Map(list.groups.map(group => [group.id, group]))
  const ordered: Section[] = []
  for (const id of list.groupOrder) {
    const section = byId.get(id)
    const total = totals?.get(id)
    if (section) {
      if (total && total > section.items.length) section.total = total
      ordered.push(section)
    } else if (id && !total) ordered.push({ group: groups.get(id), items: [] })
  }
  return ordered
}

export type DockMove =
  | { kind: 'group'; id: string; target: string }
  | { kind: 'append'; id: string; groupId: string | null }
  | { kind: 'dock'; id: string; target: string; after: boolean }

export function dockOrder({ docks, groupOrder }: DockList, move: DockMove) {
  if (move.kind === 'group') {
    const hidden = !docks.some(dock => dock.groupId === null)
    const order = hidden ? groupOrder.filter(id => id !== null) as DockList['groupOrder'] : groupOrder.slice()
    const from = order.indexOf(move.id || null)
    const to = order.indexOf(move.target || null)
    if (from < 0 || to < 0 || from === to) return
    order.splice(to, 0, ...order.splice(from, 1))
    if (hidden) order.splice(groupOrder.indexOf(null), 0, null)
    return { kind: 'group' as const, order }
  }
  const from = docks.findIndex(dock => dock.id === move.id)
  if (from < 0) return
  if (move.kind === 'append') {
    if (docks[from].groupId === move.groupId || !groupOrder.includes(move.groupId)) return
    return move
  }
  const target = docks.findIndex(dock => dock.id === move.target)
  if (target < 0 || from === target) return
  const groupId = docks[target].groupId
  const to = target + Number(move.after) - Number(from < target)
  const change = docks[from].groupId === groupId ? undefined : { id: move.id, groupId }
  if (to === from && !change) return
  const ids = docks.map(dock => dock.id)
  ids.splice(from, 1)
  ids.splice(to, 0, move.id)
  return { kind: 'dock' as const, ids, change }
}
