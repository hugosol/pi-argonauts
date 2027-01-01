import { apiRequest, fetchApi, openApp } from '../../support/auth'
import { expect, test } from '@playwright/test'
import { registerAgent, startServer, type E2EServer } from '../../support/support'
import { historyAgent, seedHistory } from '../../support/history'
import { clickMainTab } from '../../support/ui'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

// Approved S1/S2. P14/P15: a durable metadata directory, not a second status list.
// A plausible violation is a cosmetic triangle that leaves both panels present,
// or current-session cards reused with live status/actions. Real clicks and the
// metadata columns plus the explicit Resume action distinguish those errors. Long unbroken strings exercise actual wrapping.
for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`agent current/history are exclusive and readable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    server = await startServer()
    const longName = 'Long native conversation name ' + '名称'.repeat(45)
    const longPath = 'C:/project/' + 'long-directory-'.repeat(16) + '/source'
    const workspaceId = 'workspace-' + 'stable-id-'.repeat(20)
    seedHistory(server, [historyAgent({ sessionId: 'history-unknown-full-session-id-not-a-prefix', harness: 'unknown', firstRecordedAt: 1 })])
    await registerAgent(server, 'history-long-full-id', { cwd: longPath, sessionName: longName, harness: 'omp', model: 'SECRET-MODEL', sessionFile: 'C:/private/native.jsonl' })
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'agent')
    await expect(page.getByTestId('session-board')).toBeVisible()
    await page.getByRole('tab', { name: 'Agent 历史' }).click()
    const history = page.getByRole('region', { name: 'Agent 历史' })
    await expect(history).toBeVisible()
    await expect(page.getByRole('tabpanel', { name: 'Agent 历史', exact: true })).toBeVisible()
    await expect(page.getByTestId('session-board')).toBeHidden()
    const longRow = history.getByRole('article').filter({ hasText: longName })
    await expect(longRow.locator('.history-name')).toHaveText(longName)
    await expect(longRow.locator('.history-harness')).toHaveText('OMP')
    await expect(longRow).not.toContainText(workspaceId)
    await expect(longRow.getByRole('listitem')).toContainText(longPath)
    await expect(longRow.getByRole('listitem').locator('time:visible')).toHaveAttribute('datetime', /\d{4}-\d{2}-\d{2}T/)
    await expect(longRow.getByText(/^最近接入：/)).toBeVisible()
    const missing = history.getByRole('article').filter({ hasText: 'history-unknown-full-session-id-not-a-prefix' })
    await expect(missing.locator('.history-name')).toHaveText('history-unknown-full-session-id-not-a-prefix')
    await expect(missing.getByRole('listitem').locator('strong')).toHaveText('history-unknown-full-session-id-not-a-prefix')
    await expect(missing.locator('.history-harness')).toHaveText('未知宿主')
    await expect(missing.getByRole('listitem')).toContainText('首次收录')
    await expect(missing.getByRole('listitem').getByText(/^首次收录：/)).toBeVisible()
    await expect(missing.getByRole('listitem').locator('time:visible')).toHaveAttribute('datetime', '1970-01-01T00:00:00.001Z')
    await expect(missing.getByRole('button', { name: 'Resume' })).toBeDisabled()
    await expect(missing.getByRole('button', { name: 'Retro' })).toBeDisabled()
    const nativeFile = longRow.getByRole('listitem').getByText('C:/private/native.jsonl', { exact: true })
    await expect(nativeFile).toBeHidden()
    await longRow.getByText('会话详情', { exact: true }).click()
    await expect(nativeFile).toBeVisible()
    await expect(history).not.toContainText(/SECRET-MODEL|keepAlive|关机/)
    await expect(history.getByRole('group', { name: 'Agent 历史目录' }).getByRole('button', { name: 'Resume', exact: true })).toHaveCount(2)
    await expect(history.getByRole('navigation', { name: '历史分页' })).toHaveCount(1)
    await expect(history.getByRole('textbox')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const commands = longRow.getByRole('button').filter({ hasText: /^(view|Resume|Rerun|Retro)$/ })
    await expect(commands).toHaveCount(4)
    const boxes = await commands.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
    expect(boxes.every(box => box.left >= 0 && box.right <= viewport.width && box.height >= 44)).toBe(true)
    expect(boxes[3].top).toBeCloseTo(boxes[0].top)
    expect(boxes[3].left).toBeGreaterThan(boxes[2].right)
    await page.screenshot({ path: test.info().outputPath(`history-${viewport.width}.png`), fullPage: true })
    await page.getByRole('tab', { name: '当前会话' }).click()
    await expect(page.getByRole('tabpanel', { name: '当前会话', exact: true })).toBeVisible()
    await expect(page.getByTestId('session-board')).toBeVisible()
    await expect(history).toBeHidden()
    await page.getByTestId('session-details-toggle').click()
    await expect(page.getByTestId('session-native-id')).toHaveText('history-long-full-id')
    await page.screenshot({ path: test.info().outputPath('current-' + viewport.width + '.png'), fullPage: true })
    await page.getByRole('tab', { name: 'Agent 历史' }).click()
    await expect(nativeFile).toBeVisible()
    await page.getByRole('tab', { name: '当前会话' }).click()
    await expect(page.getByTestId('session-native-id')).toBeVisible()
  })
}

// P06: a real process restart, independent HTTP clients and two browser contexts
// distinguish server persistence from a browser cache or process-local list.
test('durable history survives refresh, browser closure and backend restart for independent device contexts', async ({ browser }) => {
  server = await startServer()
  const startedAt = Date.now()
  const one = await registerAgent(server, 'durable-native-one-full-id', { cwd: 'C:/durable/one', sessionName: 'Durable one', harness: 'pi' })
  const two = await registerAgent(server, 'durable-native-two-full-id', { cwd: 'C:/durable/two', harness: 'omp' })
  const first = await fetchApi(`${server.baseURL}/api/agents/history`).then((response) => response.json())
  // On Windows Node's wall clock can still show the previous tick when Rust
  // has already timestamped and persisted both records. Bound them by the next tick.
  const readAt = Date.now()
  await expect.poll(Date.now, { intervals: [1] }).toBeGreaterThan(readAt)
  const savedBy = Date.now()
  expect(first.sessions).toHaveLength(2)
  expect(first.sessions.find((row: { agentId: string }) => row.agentId === one.agentId)).toMatchObject({ agentId: one.agentId, records: [{ sessionId: 'durable-native-one-full-id', harness: 'pi', sessionName: 'Durable one', cwd: 'C:/durable/one' }] })
  expect(first.sessions.find((row: { agentId: string }) => row.agentId === two.agentId)).toMatchObject({ agentId: two.agentId, records: [{ sessionId: 'durable-native-two-full-id', harness: 'omp', sessionName: null, cwd: 'C:/durable/two' }] })
  for (const agent of first.sessions) { expect(agent.firstRecordedAt).toBeGreaterThanOrEqual(startedAt); expect(agent.firstRecordedAt).toBeLessThanOrEqual(savedBy) }
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  try {
    const page = await desktop.newPage()
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'agent')
    await page.getByRole('tab', { name: 'Agent 历史' }).click()
    await expect(page.getByRole('article').filter({ hasText: 'Durable one' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('tab', { name: 'task', exact: true })).toHaveAttribute('aria-selected', 'true')
    await clickMainTab(page, 'agent')
    await expect(page.getByRole('tabpanel', { name: 'Agent 历史', exact: true })).toBeVisible()
    await expect(page.getByRole('article').filter({ hasText: 'Durable one' })).toBeVisible()
  } finally { await desktop.close() }
  expect(await fetchApi(`${server.baseURL}/api/agents/history`).then((response) => response.json())).toEqual(first)
  await server.restart()
  expect(await fetchApi(`${server.baseURL}/api/agents/history`).then((response) => response.json())).toEqual(first)
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    const reopened = await mobile.newPage()
    const url = server.baseURL
    test.info().annotations.push({ type: 'independent browser read', description: url })
    await openApp(reopened, url)
    await expect(reopened.getByRole('tabpanel', { name: 'task', exact: true })).toBeVisible()
    await clickMainTab(reopened, 'agent')
    await expect(reopened.getByRole('tabpanel', { name: '当前会话', exact: true })).toBeVisible()
    await expect(reopened.getByTestId('session-card')).toHaveCount(0)
    await reopened.getByRole('tab', { name: 'Agent 历史' }).click()
    const history = reopened.getByRole('region', { name: 'Agent 历史' })
    await expect(history.getByRole('article')).toHaveCount(2)
    await expect(history.getByRole('article').filter({ hasText: 'Durable one' })).toBeVisible()
    await expect(history.getByRole('article', { name: 'durable-native-two-full-id', exact: true })).toBeVisible()
    const readback = await apiRequest(reopened.request, 'GET', `${url}/api/agents/history`)
    expect(readback.status()).toBe(200)
    expect(await readback.json()).toEqual(first)
    await reopened.reload()
    await expect(reopened.getByRole('tabpanel', { name: 'task', exact: true })).toBeVisible()
    await clickMainTab(reopened, 'agent')
    await expect(history.getByRole('article')).toHaveCount(2)
    await expect(history.getByRole('article', { name: 'durable-native-two-full-id', exact: true })).toBeVisible()
    expect(await fetchApi(`${server.baseURL}/api/agents/history`).then((response) => response.json())).toEqual(first)
  } finally { await mobile.close() }
})
