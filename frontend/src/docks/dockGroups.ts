import type { DockRegistration } from '../controllers/dockController'

// The registry keeps each group contiguous, including after filtering a picker.
export function dockSections<T>(items: readonly T[], groupOf: (item: T) => string | undefined) {
  const sections: { group: string | undefined; items: T[] }[] = []
  for (const item of items) {
    const group = groupOf(item)
    const last = sections.at(-1)
    if (last && last.group === group) last.items.push(item)
    else sections.push({ group, items: [item] })
  }
  return sections
}

export type DockMove =
  | { kind: 'group'; name: string; target: string }
  | { kind: 'dock'; id: string; target: string; after: boolean }

export function dockOrder(docks: DockRegistration[], move: DockMove) {
  if (move.kind === 'group') {
    const sections = dockSections(docks, dock => dock.group)
    const from = sections.findIndex(section => section.group === move.name)
    const to = sections.findIndex(section => section.group === move.target)
    if (from < 0 || to < 0 || from === to) return
    const [section] = sections.splice(from, 1)
    sections.splice(to, 0, section)
    return { ids: sections.flatMap(section => section.items.map(dock => dock.id)) }
  }

  const from = docks.findIndex(dock => dock.id === move.id)
  const target = docks.findIndex(dock => dock.id === move.target)
  if (from < 0 || target < 0 || from === target) return
  const group = docks[target].group
  const to = target + Number(move.after) - Number(from < target)
  const change = docks[from].group === group ? undefined : { id: move.id, group: group ?? null }
  if (to === from && !change) return
  const ids = docks.map(dock => dock.id)
  ids.splice(from, 1)
  ids.splice(to, 0, move.id)
  return { ids, change }
}
