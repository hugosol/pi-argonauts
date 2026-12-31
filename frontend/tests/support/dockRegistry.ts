import type { DockList, DockRegistration } from '../../src/controllers/dockController'

type FixtureDock = Omit<DockRegistration, 'groupId' | 'group'> & { groupId?: string | null }

/** 登记接口的完整响应；有名分组独立于成员，允许空组和显式指定未分组的位置。 */
export function dockRegistry(
  docks: FixtureDock[] = [],
  {
    groups = [],
    groupOrder = [...groups.map(group => group.id), null],
    creation = { available: false },
  }: Partial<Omit<DockList, 'docks'>> = {},
): DockList {
  return { groups, groupOrder, creation, docks: docks.map(dock => ({ groupId: null, ...dock })) }
}
