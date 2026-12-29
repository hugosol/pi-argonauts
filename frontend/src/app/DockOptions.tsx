import type { DockRegistration } from '../controllers/dockController'
import { dockSections } from '../docks/dockGroups'

export function dockOptionGroups(docks: readonly DockRegistration[] | null) {
  // Ungrouped registrations are always last, so a flat list needs no headings.
  if (!docks?.[0]?.group) return null
  return dockSections(docks, dock => dock.group).map(({ group, items }) => ({
    name: group ? `组：${group}` : '未分组', items,
  }))
}

export function DockOptions({ docks, showPath }: { docks: readonly DockRegistration[] | null; showPath?: boolean }) {
  const groups = dockOptionGroups(docks)
  const option = (dock: DockRegistration) => <option key={dock.id} value={dock.id}>{dock.id}{showPath && ` · ${dock.path}`}</option>
  if (!groups) return docks?.map(option)
  return groups.map(({ name, items }) => <optgroup key={name} label={name}>{items.map(option)}</optgroup>)
}
