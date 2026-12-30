import { apiRequest, openApp } from '../../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { configureScheduler, startServer, type E2EServer } from '../../support/support'
import { clickMainTab } from '../../support/ui'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

const weather = { id: 'weather', name: '目的地天气摘要', visible: true, when: '出行前需要了解目的地天气时。', description: '整理天气及穿衣建议；不预订行程。', input_rule: JSON.stringify({ inputs: { city: '需要查询的城市名称。', date: '计划出行日期。' }, outputs: { forecast: '温度、降水和穿衣建议的文本摘要。' } }), output_rule: '' }

// Approved S1 P2/P3: literal capability fields distinguish a readable preview
// from an editor, a stale/wrong identity, or node parameters. Both the list and
// three node references resolve to the same catalog identity; previews hide the Map.
test('P2 P3 catalog previews match exact shared identities referenced by nodes', async ({ page }, testInfo) => {
  server = await startServer({ herdr: {} })
  const maps = path.join(server.cwd, 'meta-data', 'workflow-maps')
  const behaviors = path.join(server.cwd, 'meta-data', 'behaviors')
  fs.mkdirSync(maps, { recursive: true })
  fs.mkdirSync(behaviors, { recursive: true })
  const weatherBytes = `${JSON.stringify(weather)}\n`
  fs.writeFileSync(path.join(behaviors, 'different-filename.json'), weatherBytes)
  const quotaBytes = JSON.stringify({ id: 'quota', name: '额度恢复时间', when: '<img src=x onerror="window.templateExecuted=true">', description: '<script>window.templateExecuted=true</script>', input_rule: JSON.stringify({ inputs: { account: '仅作说明的账户名称。' }, outputs: { reset: '预计恢复时间；不是实际结果。' } }), output_rule: '' })
  fs.writeFileSync(path.join(behaviors, 'quota-description.json'), quotaBytes)
  const mapBytes = JSON.stringify({ title: '业务核对', description: '只读定义', variables: [], nodes: {
    A: { title: '查询上海', behavior_id: 'weather', input_message: JSON.stringify({ city: '上海' }), dock: 'unregistered-dock', blocked_by: [] },
    B: { title: '核对额度', behavior_id: 'quota', input_message: JSON.stringify({ account: 'not-a-real-account' }), dock: 'unregistered-dock', blocked_by: ['A'] },
    C: { title: '查询北京', behavior_id: 'weather', input_message: JSON.stringify({ city: '北京' }), dock: 'unregistered-dock', blocked_by: [] },
  } })
  fs.writeFileSync(path.join(maps, 'work.json'), mapBytes)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'behavior')
  const listing = page.getByRole('region', { name: '共享 Behavior 列表', exact: true })
  await listing.getByRole('button', { name: '目的地天气摘要 · weather', exact: true }).click()
  const capability = page.getByRole('region', { name: 'Behavior 预览', exact: true })
  const expectWeather = async () => {
    for (const text of ['weather', '目的地天气摘要', '出行前需要了解目的地天气时。']) {
      await expect(capability.getByText(text, { exact: true })).toBeVisible()
    }
    await expect(capability.getByRole('region', { name: 'description', exact: true })).toHaveText('整理天气及穿衣建议；不预订行程。')
    await expect(capability.getByText('当前 output_rule：空文本', { exact: true })).toBeVisible()
    for (const text of ['city', '需要查询的城市名称。', 'date', '计划出行日期。', 'forecast', '温度、降水和穿衣建议的文本摘要。']) {
      await expect(capability.getByRole('region', { name: 'input_rule', exact: true })).toContainText(text)
    }
    await expect(capability.locator('textarea, input, [contenteditable="true"]')).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Behavior 明细', exact: true })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Map 预览', exact: true })).toHaveCount(0)
  }
  await expectWeather()
  const directory = (await listing.boundingBox())!
  const preview = (await capability.boundingBox())!
  expect(directory.x + directory.width).toBeLessThanOrEqual(preview.x)
  const when = (await capability.getByRole('region', { name: 'when', exact: true }).boundingBox())!
  const description = (await capability.getByRole('region', { name: 'description', exact: true }).boundingBox())!
  expect(when.x + when.width).toBeLessThanOrEqual(description.x)
  await page.screenshot({ path: testInfo.outputPath('behavior-preview.png'), fullPage: true })
  await capability.getByRole('button', { name: '查看 JSON', exact: true }).click()
  const raw = capability.getByLabel('Behavior 原始定义', { exact: true })
  await expect(raw).toBeVisible()
  expect(JSON.parse(await raw.innerText())).toEqual(weather)
  await capability.getByRole('button', { name: '返回能力说明', exact: true }).click()
  await expect(raw).toBeHidden()
  await expectWeather()
  await clickMainTab(page, 'scheduler')
  await page.getByRole('button', { name: '业务核对', exact: true }).click()
  for (const node of ['查询上海 A', '查询北京 C']) {
    await page.getByRole('region', { name: '节点列表', exact: true }).getByRole('button', { name: node, exact: true }).click()
    const details = page.getByRole('region', { name: 'node 详情', exact: true })
    await expect(capability).toHaveCount(0)
    await expect(details.getByRole('button', { name: 'Behavior 明细', exact: true })).toHaveCount(0)
    await clickMainTab(page, 'behavior')
    await listing.getByRole('button', { name: '目的地天气摘要 · weather', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expectWeather()
    await expect(details).toHaveCount(0)
    await clickMainTab(page, 'scheduler')
  }
  await page.getByRole('region', { name: '节点列表', exact: true }).getByRole('button', { name: '核对额度 B', exact: true }).click()
  await clickMainTab(page, 'behavior')
  await listing.getByRole('button', { name: '额度恢复时间 · quota', exact: true }).click()
  await expect(capability.getByText('quota', { exact: true })).toBeVisible()
  for (const text of ['额度恢复时间', '<img src=x onerror="window.templateExecuted=true">']) {
    await expect(capability.getByText(text, { exact: true })).toBeVisible()
  }
  await expect(capability.getByRole('region', { name: 'description', exact: true })).toHaveText('<script>window.templateExecuted=true</script>')
  await expect(capability.locator('img, script')).toHaveCount(0)
  for (const text of ['account', '仅作说明的账户名称。', 'reset', '预计恢复时间；不是实际结果。']) {
    await expect(capability.getByRole('region', { name: 'input_rule', exact: true })).toContainText(text)
  }
  await expect(capability.getByText('目的地天气摘要', { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).templateExecuted)).toBeUndefined()
  await expect(capability.locator('img, script')).toHaveCount(0)
  expect(server.herdrCalls()).toEqual([])
  expect(fs.readFileSync(path.join(behaviors, 'different-filename.json'), 'utf8')).toBe(weatherBytes)
  expect(fs.readFileSync(path.join(behaviors, 'quota-description.json'), 'utf8')).toBe(quotaBytes)
  expect(fs.readFileSync(path.join(maps, 'work.json'), 'utf8')).toBe(mapBytes)
})

// P6/P16 and direct-only scanning: existing production behavior is exercised,
// not replaced. Cwd-relative lookup, filename identity, recursion, or looking
// in the Map directory would each disagree with these fixed expected texts/IDs.
test('P6 P16 configured config-relative behaviors are independent and reusable across nodes Maps and filename changes', async ({ page }) => {
  server = await startServer({ separateCwd: true })
  const root = path.dirname(server.configPath)
  const maps = path.join(root, 'plans')
  const behaviors = path.join(root, 'capabilities')
  fs.mkdirSync(maps, { recursive: true })
  fs.mkdirSync(path.join(behaviors, 'nested'), { recursive: true })
  const bytes = `${JSON.stringify(weather)}\n`
  fs.writeFileSync(path.join(behaviors, 'not-weather.JSON'), bytes)
  fs.writeFileSync(path.join(behaviors, 'notes.txt'), 'not JSON')
  fs.writeFileSync(path.join(behaviors, 'nested', 'excluded.json'), JSON.stringify({ ...weather, id: 'nested', name: '嵌套错误能力' }))
  fs.writeFileSync(path.join(maps, 'template-decoy.json'), JSON.stringify({ ...weather, id: 'map-decoy', name: 'Map 目录错误能力' }))
  const wrongCwd = path.join(server.cwd, 'capabilities')
  fs.mkdirSync(wrongCwd)
  fs.writeFileSync(path.join(wrongCwd, 'not-weather.JSON'), JSON.stringify({ ...weather, name: '工作目录错误能力' }))
  fs.writeFileSync(path.join(behaviors, 'plan-decoy.txt'), 'not a Map')
  fs.writeFileSync(path.join(maps, 'first.json'), JSON.stringify({ title: '第一张计划', description: '', variables: [], nodes: {
    A: { title: '上海天气', behavior_id: 'weather', input_message: JSON.stringify({ city: '上海' }), dock: 'unregistered-dock', blocked_by: [] },
    B: { title: '北京天气', behavior_id: 'weather', input_message: JSON.stringify({ city: '北京' }), dock: 'unregistered-dock', blocked_by: ['A'] },
  } }))
  fs.writeFileSync(path.join(maps, 'second.json'), JSON.stringify({ title: '第二张计划', description: '', variables: [], nodes: {
    C: { title: '广州天气', behavior_id: 'weather', input_message: JSON.stringify({ city: '广州' }), dock: 'unregistered-dock', blocked_by: [] },
  } }))
  configureScheduler(server, { map_directory: 'plans', behavior_directory: 'capabilities' })
  await server.restart()
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  const catalog = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(catalog.status()).toBe(200)
  expect(await catalog.json()).toEqual({ behaviors: [weather] })
  const listing = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/maps`)
  const mapCatalog = await listing.json()
  expect({ ...mapCatalog, files: mapCatalog.files.sort() }).toEqual({
    files: ['first.json', 'second.json', 'template-decoy.json'],
    groups: {},
    titles: { 'first.json': '第一张计划', 'second.json': '第二张计划' },
    groups: {},
  })
  for (const [filename, node, city] of [['first.json', '上海天气 A', '上海'], ['first.json', '北京天气 B', '北京'], ['second.json', '广州天气 C', '广州']]) {
    await page.locator(`[data-map-file="${filename}"]`).click()
    await page.getByRole('region', { name: '节点列表', exact: true }).getByRole('button', { name: node, exact: true }).click()
    const details = page.getByRole('region', { name: 'node 详情', exact: true })
    await expect(details.getByTestId('node-input')).toContainText(city)
    await clickMainTab(page, 'behavior')
    await page.getByRole('region', { name: '共享 Behavior 列表', exact: true }).getByRole('button', { name: '目的地天气摘要 · weather', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Behavior 预览', exact: true }).getByRole('heading', { name: '目的地天气摘要', exact: true })).toBeVisible()
    await clickMainTab(page, 'scheduler')
  }
  fs.renameSync(path.join(behaviors, 'not-weather.JSON'), path.join(behaviors, 'renamed-again.json'))
  // Re-enter the page to read current files; ticket 07 owns full explicit reload coverage.
  await page.reload()
  await clickMainTab(page, 'scheduler')
  await page.getByRole('button', { name: '第二张计划', exact: true }).click()
  await page.getByRole('region', { name: '节点列表', exact: true }).getByRole('button', { name: '广州天气 C', exact: true }).click()
  await clickMainTab(page, 'behavior')
  await page.getByRole('region', { name: '共享 Behavior 列表', exact: true }).getByRole('button', { name: '目的地天气摘要 · weather', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Behavior 预览', exact: true })).toContainText('目的地天气摘要')
  expect(await (await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)).json()).toEqual({ behaviors: [weather] })
  expect(fs.readFileSync(path.join(behaviors, 'renamed-again.json'), 'utf8')).toBe(bytes)
})

// P7/P8 S1+S2: a real file obstructs a missing configured multi-level directory.
// Swallowing the filesystem error would incorrectly render the normal empty state.
test('P7 P8 behavior parents are created while obstructing files report a distinct creation failure', async ({ page }) => {
  server = await startServer({ separateCwd: true })
  const parent = path.join(path.dirname(server.configPath), 'missing', 'parents')
  const behaviors = path.join(parent, 'behaviors')
  configureScheduler(server, { behavior_directory: 'missing/parents/behaviors' })
  await server.restart()
  expect(fs.existsSync(parent)).toBe(false)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  await expect(page.getByTestId('scheduler-behavior-empty')).toBeVisible()
  expect(fs.readdirSync(behaviors)).toEqual([])
  fs.rmdirSync(behaviors)
  fs.writeFileSync(behaviors, 'DO NOT REPLACE THIS USER FILE')
  await page.getByRole('button', { name: '刷新全部' }).click()
  await expect(page.getByTestId('scheduler-behavior-error')).toBeVisible()
  await expect(page.getByTestId('scheduler-behavior-empty')).toHaveCount(0)
  const failure = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(failure.status()).toBe(500)
  expect(await failure.json()).toMatchObject({ code: 'behavior-directory-create-failed' })
  expect(fs.readFileSync(behaviors, 'utf8')).toBe('DO NOT REPLACE THIS USER FILE')
  fs.unlinkSync(behaviors)
  fs.mkdirSync(behaviors)
  await page.getByRole('button', { name: '刷新全部' }).click()
  await expect(page.getByTestId('scheduler-behavior-error')).toHaveCount(0)
  await expect(page.getByTestId('scheduler-behavior-empty')).toBeVisible()
  const empty = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(empty.status()).toBe(200)
  expect(await empty.json()).toEqual({ behaviors: [] })
})

// P8 S1+S2: deny the real Windows directory-list permission, keeping fs::read_dir
// in the exercised production path. Both empty-success and stale-data fallbacks
// would fail the explicit HTTP error and visible-error/absent-empty observations.
test('P5 P35 actual unreadable shared behavior directory reports read failure and recovers without rewriting definitions', async ({ page }) => {
  server = await startServer()
  const behaviors = path.join(server.cwd, 'meta-data', 'behaviors')
  fs.mkdirSync(behaviors, { recursive: true })
  const bytes = `${JSON.stringify(weather, null, 2)}\n`
  fs.writeFileSync(path.join(behaviors, 'weather.json'), bytes)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'behavior')
  const initial = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(initial.status()).toBe(200)
  expect(await initial.json()).toEqual({ behaviors: [weather] })
  const user = execFileSync('whoami.exe', [], { encoding: 'utf8' }).trim()
  try {
    execFileSync('icacls.exe', [behaviors, '/deny', `${user}:(RD)`])
    expect(() => fs.readdirSync(behaviors)).toThrow()
    await page.getByRole('button', { name: '刷新全部', exact: true }).click()
    await expect(page.getByTestId('scheduler-behavior-error')).toBeVisible()
    await expect(page.getByTestId('scheduler-behavior-empty')).toHaveCount(0)
    const failure = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
    expect(failure.status()).toBe(500)
    expect(await failure.json()).toMatchObject({ code: 'behavior-directory-read-failed' })
  } finally {
    execFileSync('icacls.exe', [behaviors, '/remove:d', user])
  }
  await page.getByRole('button', { name: '刷新全部', exact: true }).click()
  await expect(page.getByTestId('scheduler-behavior-error')).toHaveCount(0)
  await page.getByRole('region', { name: '共享 Behavior 列表', exact: true }).getByRole('button', { name: '目的地天气摘要 · weather', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Behavior 预览', exact: true })).toContainText('整理天气及穿衣建议；不预订行程。')
  const recovered = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(recovered.status()).toBe(200)
  expect(await recovered.json()).toEqual({ behaviors: [weather] })
  expect(fs.readFileSync(path.join(behaviors, 'weather.json'), 'utf8')).toBe(bytes)
  expect(fs.readdirSync(behaviors)).toEqual(['weather.json'])
})

// Approved S1 + S2: actual page and the exact HTTP catalog it calls, real files.
// P7 independent source: meta-data/behaviors is created without samples. A
// hard-coded empty result or a destructive default installer fails after seeding.
test('P7 shared behavior default creates empty parents and preserves existing definitions', async ({ page }) => {
  server = await startServer({ separateCwd: true })
  const directory = path.join(server.cwd, 'meta-data', 'behaviors')
  expect(fs.existsSync(directory)).toBe(false)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'scheduler')
  await expect(page.getByTestId('scheduler-behavior-empty')).toHaveText('共享 Behavior 目录没有 Behavior JSON 文件。')
  expect(fs.readdirSync(directory)).toEqual([])
  const first = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(first.status()).toBe(200)
  expect(await first.json()).toEqual({ behaviors: [] })
  const bytes = `${JSON.stringify(weather, null, 2)}\n`
  fs.writeFileSync(path.join(directory, 'personal-not-the-id.json'), bytes)
  await page.getByRole('button', { name: '刷新全部' }).click()
  await expect(page.getByTestId('scheduler-behavior-empty')).toHaveCount(0)
  const loaded = await apiRequest(page.request, 'GET', `${server.baseURL}/api/scheduler/behaviors`)
  expect(loaded.status()).toBe(200)
  expect(await loaded.json()).toEqual({ behaviors: [weather] })
  expect(fs.readFileSync(path.join(directory, 'personal-not-the-id.json'), 'utf8')).toBe(bytes)
  expect(fs.readdirSync(directory)).toEqual(['personal-not-the-id.json'])
})
