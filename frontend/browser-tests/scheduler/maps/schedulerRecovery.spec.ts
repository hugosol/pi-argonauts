import { apiRequest, openApp } from '../../support/auth'
import { registerServiceCanary } from './serviceCanary'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startServer, type E2EServer } from '../../support/support'
import { clickMainTab } from '../../support/ui'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

// Approved S1 + production S2. P22 requires identifying the bad node/field, not
// silently defaulting blocked_by. Independent counterexample: the only node is
// work and deliberately omits blocked_by. A generic error without node location
// is insufficient when the user has many nodes to repair.
test('P22 missing blocked_by identifies the Map file, node and required field', async ({ page }) => {
  server = await startServer()
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  fs.mkdirSync(maps, { recursive: true })
  const bytes = '{"title":"Missing dependency field","description":"","variables":[],"nodes":{"work":{"title":"Work","behavior_id":"shared","input_message":"","dock":""}}}'
  fs.writeFileSync(path.join(maps, 'missing-blocked-by.json'), bytes)
  const response = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/maps/missing-blocked-by.json`)
  expect(response.status()).toBe(500)
  const problem = await response.json()
  expect(problem.code).toBe('map-structure-invalid')
  expect(problem.message).toContain('missing-blocked-by.json')
  expect(problem.message).toContain('nodes.work')
  expect(problem.message).toContain('missing field `blocked_by`')
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  await page.getByRole('button', { name: 'missing-blocked-by.json', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('nodes.work')
  await expect(page.getByRole('group', { name: 'Map 依赖图', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '检查', exact: true }).click()
  const result = page.getByRole('region', { name: 'Map 检查结果' })
  await expect(result).toContainText('map-structure-invalid')
  await expect(result).toContainText('nodes.work')
  expect(fs.readFileSync(path.join(maps, 'missing-blocked-by.json'), 'utf8')).toBe(bytes)
})

// S2/P22: node is an object with required named fields, never a positional tuple.
// Serde's positional struct representation would accidentally accept this array.
test('P22 node arrays are not accepted as named node definitions', async ({ request }) => {
  server = await startServer()
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  fs.mkdirSync(maps, { recursive: true })
  fs.writeFileSync(path.join(maps, 'node-array.json'), '{"title":"Bad node","description":"","variables":[],"nodes":{"work":["Work","shared",{},[]]}}')
  const response = await apiRequest(request, 'GET', `${server.baseURL}/api/scheduler/maps/node-array.json`)
  expect(response.status()).toBe(500)
  expect((await response.json()).message).toContain('nodes.work')
})

// S1/S2/P22: each row is a separate real file and independently written expected
// diagnostic. Missing, null, wrong type, misspelling and version are not aliases.
// This extends existing strict behavior rather than manufacturing a red state.
test('P22 Map and node required fields, types, unknown keys and versions are strict', async ({ page }) => {
  server = await startServer()
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  fs.mkdirSync(maps, { recursive: true })
  const valid = { title: '', description: '', variables: [], nodes: {
    work: { title: '', behavior_id: '', input_message: JSON.stringify({}), dock: 'unregistered-dock', blocked_by: [] },
  } }
  const cases: { name: string; value: unknown; expected: string[] }[] = []
  for (const field of ['title', 'description', 'variables', 'nodes'] as const) {
    const value: Record<string, unknown> = { ...valid }
    delete value[field]
    cases.push({ name: `missing-map-${field}`, value, expected: [`missing field \`${field}\``] })
  }
  for (const field of ['title', 'behavior_id', 'input_message', 'dock', 'blocked_by'] as const) {
    const work: Record<string, unknown> = { ...valid.nodes.work }
    delete work[field]
    cases.push({ name: `missing-node-${field}`, value: { ...valid, nodes: { work } }, expected: ['nodes.work', `missing field \`${field}\``] })
  }
  for (const [field, wrong, diagnostic] of [
    ['title', [], 'string'], ['description', false, 'string'], ['nodes', [], 'JSON object'],
  ] as const) cases.push({ name: `type-map-${field}`, value: { ...valid, [field]: wrong }, expected: [field, diagnostic] })
  for (const [field, wrong, diagnostic] of [
    ['title', 7, 'string'], ['behavior_id', {}, 'string'], ['input_message', [], 'string'], ['blocked_by', 'work', 'sequence'],
  ] as const) cases.push({ name: `type-node-${field}`, value: { ...valid, nodes: { work: { ...valid.nodes.work, [field]: wrong } } }, expected: [`nodes.work.${field}`, diagnostic] })
  cases.push(
    // dock accepts a string or a dynamic declaration; {} is neither. Keep the
    // public field diagnostic without asserting an obsolete string-only type.
    { name: 'type-node-dock', value: { ...valid, nodes: { work: { ...valid.nodes.work, dock: {} } } }, expected: ['nodes.work.dock'] },
    { name: 'misspelled-blockedBy', value: { ...valid, nodes: { work: { title: '', behavior_id: '', input_message: '', dock: '', blockedBy: [] } } }, expected: ['nodes.work', 'unknown field `blockedBy`'] },
    { name: 'unknown-map-field', value: { ...valid, node_behaviors: {} }, expected: ['unknown field `node_behaviors`'] },
    { name: 'unknown-node-field', value: { ...valid, nodes: { work: { ...valid.nodes.work, typo: true } } }, expected: ['nodes.work', 'unknown field `typo`'] },
    { name: 'legacy-version-one', value: { ...valid, schema_version: 1 }, expected: ['unknown field `schema_version`'] },
    { name: 'unknown-version', value: { ...valid, schema_version: 9 }, expected: ['unknown field `schema_version`'] },
    { name: 'fractional-version', value: { ...valid, schema_version: 1.5 }, expected: ['unknown field `schema_version`'] },
    { name: 'null-nodes', value: { ...valid, nodes: null }, expected: ['nodes', 'null'] },
    { name: 'null-input', value: { ...valid, nodes: { work: { ...valid.nodes.work, input_message: null } } }, expected: ['nodes.work.input_message', 'null'] },
    { name: 'null-blocked-by', value: { ...valid, nodes: { work: { ...valid.nodes.work, blocked_by: null } } }, expected: ['nodes.work.blocked_by', 'null'] },
    { name: 'null-title', value: { ...valid, title: null }, expected: ['title', 'null'] },
    { name: 'non-string-prerequisite', value: { ...valid, nodes: { work: { ...valid.nodes.work, blocked_by: [7] } } }, expected: ['nodes.work.blocked_by[0]', 'string'] },
    { name: 'root-array', value: [1, '', '', {}], expected: ['object'] },
    { name: 'empty-node-object', value: { ...valid, nodes: { work: {} } }, expected: ['nodes.work', 'missing field'] },
  )
  for (const item of cases) fs.writeFileSync(path.join(maps, `${item.name}.json`), JSON.stringify(item.value))
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  for (const item of cases) {
    const response = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/maps/${item.name}.json`)
    expect(response.status(), item.name).toBe(500)
    const problem = await response.json()
    expect(problem.code).toBe('map-structure-invalid')
    expect(problem.message).toContain(`${item.name}.json`)
    for (const text of item.expected) expect(problem.message, item.name).toContain(text)
    await page.getByRole('button', { name: `${item.name}.json`, exact: true }).click()
    for (const text of item.expected) await expect(page.getByRole('alert')).toContainText(text)
    await expect(page.getByRole('group', { name: 'Map 依赖图', exact: true })).toHaveCount(0)
  }
})

// Check the server's diagnostics without requiring a valid graph to browse a definition.
test('P23 missing, self and cyclic dependencies stay accessible and match the explicit check', async ({ page }) => {
  server = await startServer()
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  fs.mkdirSync(maps, { recursive: true })
  const node = { title: 'Work', behavior_id: 'shared', input_message: '', dock: 'unregistered-dock', blocked_by: [] as string[] }
  const cases = [
    { name: 'unknown.json', nodes: { A: { ...node, blocked_by: ['ghost'] } }, code: 'dependency-invalid', sources: ['ghost'] },
    { name: 'self.json', nodes: { A: { ...node, blocked_by: ['A'] } }, code: 'dependency-invalid', sources: ['A'] },
    { name: 'cycle.json', nodes: {
      A: { ...node, blocked_by: ['B'] }, B: { ...node, blocked_by: ['A'] }, independent: node,
    }, code: 'dependency-cycle', sources: ['A', 'B'] },
  ]
  for (const item of cases) fs.writeFileSync(path.join(maps, item.name), JSON.stringify({ title: item.name, description: '', variables: [], nodes: item.nodes }))
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  for (const item of cases) {
    const url = server.baseURL + '/api/scheduler/maps/' + item.name
    const source = fs.readFileSync(path.join(maps, item.name), 'utf8')
    const response = await apiRequest(page.request, 'GET', url)
    expect(response.ok()).toBe(true)
    expect((await response.json()).nodes).toMatchObject(item.nodes)
    await page.getByRole('button', { name: item.name, exact: true }).click()
    const graph = page.getByRole('group', { name: 'Map 依赖图', exact: true })
    await expect(graph.getByRole('button')).toHaveCount(Object.keys(item.nodes).length)
    await graph.getByRole('button', { name: 'Work A', exact: true }).click()
    await page.getByText('更多配置', { exact: true }).click()
    await expect(page.getByRole('region', { name: 'blocked_by', exact: true })).toContainText(item.nodes.A.blocked_by[0])
    await expect(page.getByRole('button', { name: '修改 node', exact: true })).toBeEnabled()
    const result = page.getByRole('region', { name: 'Map 检查结果', exact: true })
    await expect(result).toHaveCount(0)
    const report = await (await apiRequest(page.request, 'POST', url + '/check')).json()
    expect(report.valid).toBe(false)
    expect(report.issues).toContainEqual(expect.objectContaining({ code: item.code, sources: item.sources }))
    await page.getByRole('button', { name: '检查', exact: true }).click()
    await expect(result.getByRole('listitem')).toHaveCount(report.issues.length)
    for (const [index, issue] of report.issues.entries()) {
      const row = result.getByRole('listitem').nth(index)
      for (const text of [issue.code, issue.message, issue.suggestion]) await expect(row).toContainText(text)
    }
    expect(fs.readFileSync(path.join(maps, item.name), 'utf8')).toBe(source)
  }
})

// S1/S2/P22: explicit empty text and arrays are not omission; input is
// opaque text, even when it looks like JSON or Markdown validation rules.
test('P22 empty Map and empty node text remain legal without external bindings', async ({ page }) => {
  server = await startServer({ herdr: {} })
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  fs.mkdirSync(maps, { recursive: true })
  const originals = new Map([
    ['empty-map.json', '{"title":"","description":"","variables":[],"nodes":{}}'],
    ['empty-node.json', '{"title":"","description":"","variables":[],"nodes":{"E":{"title":"","behavior_id":"","input_message":"","dock":"","blocked_by":[]}}}'],
    ['text-input.json', '{"title":"Text input","description":"","variables":[],"nodes":{"P":{"title":"Input","behavior_id":"missing-behavior","input_message":"# required: city; {not JSON}","dock":"unregistered-dock","blocked_by":[]}}}'],
  ])
  for (const [name, bytes] of originals) fs.writeFileSync(path.join(maps, name), bytes)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  for (const [name, bytes] of originals) {
    const response = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/maps/${name}`)
    expect(response.status(), name).toBe(200)
    const actual = await response.json()
    const expected = JSON.parse(bytes)
    expect(actual).toMatchObject(expected)
    expect(Object.keys(actual.nodes).sort()).toEqual(Object.keys(expected.nodes).sort())
    await page.getByRole('button', { name: name === 'text-input.json' ? 'Text input' : name, exact: true }).click()
    await expect(page.getByRole('region', { name: 'Map 预览', exact: true })).toBeVisible()
    const nodes = page.getByRole('region', { name: '节点列表', exact: true })
    await expect(nodes.getByRole('button')).toHaveCount(name === 'empty-map.json' ? 0 : 1)
    if (name !== 'empty-map.json') {
      await nodes.getByRole('button').click()
      await expect(page.getByTestId('node-input')).toHaveText(name === 'empty-node.json' ? '' : '# required: city; {not JSON}')
      await page.getByText('更多配置', { exact: true }).click()
      await expect(page.getByRole('region', { name: 'blocked_by', exact: true }).getByRole('listitem')).toHaveCount(0)
    }
  }
  for (const [name, bytes] of originals) expect(fs.readFileSync(path.join(maps, name), 'utf8')).toBe(bytes)
  expect(server.herdrCalls()).toEqual([])
  expect(server.herdrTabs()).toEqual([])
})

// S1/S2/P24/P29: A -> bad B -> C with real disk failures, not route mocks or a
// broken whole directory. An opened behavior must clear with the old node.
// Bad JSON, trailing JSON, bad structure, bad dependency
// and a file removed after listing are separate scenarios. Each retains a valid
// neighbor and independently named node/parameter text to expose stale results.
for (const failure of ['json', 'trailing-json', 'structure', 'binding', 'file-load'] as const) {
  test(`P24 P29 ${failure}: clears the previous graph and details and opens a healthy neighbor`, async ({ page }, testInfo) => {
    server = await startServer({ herdr: {} })
    const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
    const behaviors = path.join(server.cwd, 'meta-data', 'behaviors')
    fs.mkdirSync(maps, { recursive: true })
    fs.mkdirSync(behaviors, { recursive: true })
    const behaviorBytes = '{"id":"shared","name":"Shared recovery capability","when":"Inspect plans","description":"Read-only recovery evidence","input_rule":"","output_rule":""}'
    fs.writeFileSync(path.join(behaviors, 'capability.json'), behaviorBytes)
    const service = await registerServiceCanary(server)
    const a = '{"title":"Healthy A","description":"First result","variables":[],"nodes":{"A":{"title":"Only A","behavior_id":"shared","input_message":"alpha-only","dock":"unregistered-dock","blocked_by":[]}}}'
    const c = '{"title":"Healthy C","description":"Recovery result","variables":[],"nodes":{"C":{"title":"Only C","behavior_id":"shared","input_message":"charlie-only","dock":"unregistered-dock","blocked_by":[]}}}'
    const badInputs = {
      json: '{"title":',
      'trailing-json': `${a} {"extra":"not allowed"}`,
      structure: '{"title":"Invalid B","description":"","variables":[],"nodes":{"B":{"title":"Bad B","behavior_id":"shared","input_message":"","dock":"","blockedBy":[]}}}',
      binding: '{"title":"Invalid B","description":"","variables":[],"outputs":{"result":null},"nodes":{}}',
      'file-load': a,
    }
    const expected = { json: 'EOF', 'trailing-json': 'trailing', structure: 'blockedBy', binding: 'outputs.result', 'file-load': 'Map 文件读取失败' }
    const originals = { 'a.json': a, 'b.json': badInputs[failure], 'c.json': c }
    for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(maps, name), bytes)
    const callsBefore = server.herdrCalls(), tabsBefore = server.herdrTabs()
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'scheduler')
    const list = page.getByTestId('scheduler-map-list')
    await expect.poll(async () => (await list.getByRole('listitem').allTextContents()).sort()).toEqual(['Healthy A', 'Healthy C', failure === 'file-load' ? 'Healthy A' : 'b.json'].sort())
    await list.locator('[data-map-file="a.json"]').click()
    const nodes = page.getByRole('region', { name: '节点列表', exact: true })
    const details = page.getByRole('region', { name: 'node 详情', exact: true })
    await nodes.getByRole('button', { name: 'Only A A', exact: true }).click()
    await expect(details).toContainText('alpha-only')
    await clickMainTab(page, 'behavior')
    await page.getByRole('region', { name: '共享 Behavior 列表', exact: true }).getByRole('button', { name: 'Shared recovery capability · shared', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Behavior 预览', exact: true })).toBeVisible()
    await clickMainTab(page, 'scheduler')
    if (failure === 'file-load') fs.unlinkSync(path.join(maps, 'b.json'))
    const response = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/maps/b.json`)
    expect(response.status()).toBe(500)
    expect((await response.json()).message).toContain(expected[failure])
    await list.locator('[data-map-file="b.json"]').click()
    await expect(page.getByRole('alert')).toContainText(expected[failure])
    await expect(page.getByRole('alert')).toContainText('b.json')
    await expect(nodes).toHaveCount(0)
    await expect(details).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Behavior 预览', exact: true })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Map 预览', exact: true })).toHaveCount(0)
    await expect(page.getByTestId('panel-scheduler')).not.toContainText('alpha-only')
    await expect(list.getByRole('button', { name: 'Healthy C', exact: true })).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath(`${failure}-cleared.png`), fullPage: true })
    await list.getByRole('button', { name: 'Healthy C', exact: true }).click()
    await nodes.getByRole('button', { name: 'Only C C', exact: true }).click()
    await expect(nodes.getByRole('button')).toHaveCount(1)
    await expect(details).toContainText('charlie-only')
    await expect(details).not.toContainText('alpha-only')
    await expect(page.getByRole('region', { name: 'Map 预览', exact: true })).toContainText('Healthy C')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`${failure}-recovered.png`), fullPage: true })
    for (const [name, bytes] of Object.entries(originals)) {
      if (failure === 'file-load' && name === 'b.json') expect(fs.existsSync(path.join(maps, name))).toBe(false)
      else expect(fs.readFileSync(path.join(maps, name), 'utf8')).toBe(bytes)
    }
    expect(fs.readFileSync(path.join(behaviors, 'capability.json'), 'utf8')).toBe(behaviorBytes)
    expect(server.herdrCalls()).toEqual(callsBefore)
    expect(server.herdrTabs()).toEqual(tabsBefore)
    expect(fs.existsSync(service.marker)).toBe(false)
    expect(fs.existsSync(path.join(server.cwd, 'extension-executed'))).toBe(false)
  })
}
