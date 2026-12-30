import { expect, it } from 'vitest'
import type { Brick } from '../../src/controllers/suiteController'
import { equipmentId } from '../../src/suites/Equipment'

const base: Brick = {
  id: 'review', name: 'Review', brickType: 'feature', harnesses: ['omp'], sources: [], suites: [],
  skills: [], extensions: [], prompts: [], mcpServers: {}, lspServers: {}, dapAdapters: {},
}

it('selects an equipment silhouette by resource family, not by the number of entries', () => {
  expect(equipmentId({ ...base, skills: ['a', 'b'] })).toBe('grimoire')
  expect(equipmentId({ ...base, extensions: ['a'] })).toBe('armor')
  expect(equipmentId({ ...base, harnesses: ['pi'], prompts: ['a'] })).toBe('scroll')
  expect(equipmentId({ ...base, mcpServers: { a: {}, b: {} } })).toBe('sword')
  expect(equipmentId({ ...base, lspServers: { a: {} } })).toBe('eye')
  expect(equipmentId({ ...base, dapAdapters: { a: {} } })).toBe('orb')
  expect(equipmentId({ ...base, skills: ['a'], mcpServers: { b: {} } })).toBe('sword-shield')
  expect(equipmentId(base)).toBe('sword-shield')
})

it('respects a chosen preset but never treats unknown names as artwork or missing configuration', () => {
  const brick = { ...base, extensions: ['tool'] }
  expect(equipmentId({ ...brick, icon: 'winged-boots' })).toBe('winged-boots')
  for (const icon of ['future-item', 'constructor', '__proto__', 'custom.png', '']) {
    expect(equipmentId({ ...brick, icon })).toBe('sword-shield')
  }
})
