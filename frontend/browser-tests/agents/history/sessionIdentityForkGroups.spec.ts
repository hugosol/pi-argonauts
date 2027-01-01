import { apiRequest, openApp } from '../../support/auth'
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { postAsAgent, registerAgent, retireAgent, startServer, type AgentConnection, type E2EServer } from '../../support/support'
import { clickMainTab } from '../../support/ui'
import { historyAgent, historySnapshot, seedHistory } from '../../support/history'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

test('a moved session keeps its open details through a viewer visit, resizing and chapter search', async ({ page }, info) => {
  const host = server = await startServer()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const names = ['整理接口说明', '核对工作目录', '检查会话恢复', '准备发起选项', '检查用户输入']
  const connections = []
  for (const [i, sessionName] of names.entries()) {
    const sessionId = `chapter-${i}`
    const sessionFile = path.join(host.cwd, `${sessionId}.jsonl`)
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: host.cwd }) + '\n')
    const connection = await registerAgent(host, sessionId, {
      cwd: host.cwd, harness: 'pi', sessionName, sessionFile,
      ...(i ? { forkSources: [{ kind: 'fork', sessionId, parentSessionId: 'chapter-0' }] } : {}),
    })
    connections.push(connection)
    expect((await postAsAgent(host, '/api/sessions/events', connection, {
      kind: 'state', data: { value: i === 0 ? 'working' : 'idle' },
    })).ok).toBe(true)
  }
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  const first = page.getByTestId('session-card').filter({ hasText: names[0] })
  await first.getByTestId('session-details-toggle').click()
  expect((await postAsAgent(host, '/api/sessions/events', connections[0], {
    kind: 'state', data: { value: 'awaiting-input' },
  })).ok).toBe(true)
  await expect(first.getByText('等待用户输入', { exact: true })).toBeVisible()
  await expect(first.getByTestId('session-native-id')).toBeVisible()
  await page.screenshot({ path: info.outputPath('roster.png') })
  await first.getByRole('button', { name: 'view' }).click()
  await expect(page.getByRole('tabpanel', { name: 'viewer' })).toBeVisible()
  await clickMainTab(page, 'agent')
  await expect(first.getByTestId('session-native-id')).toBeVisible()
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const chapter = page.getByRole('article')
  await expect(chapter.getByRole('listitem')).toHaveCount(3)
  await page.screenshot({ path: info.outputPath('chapter.png') })
  await page.getByRole('searchbox', { name: '搜索历史' }).fill(names[0])
  await expect(chapter.getByText(names[0], { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('searchbox')).toHaveValue(names[0])
  await page.screenshot({ path: info.outputPath('chapter-phone.png') })
  await page.getByRole('tab', { name: '当前会话' }).click()
  await expect(first.getByTestId('session-native-id')).toBeVisible()
  await expect(first.getByRole('button', { name: 'view' })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: info.outputPath('roster-phone.png') })
})

test('heartbeat renames and clears a fork in current and open history without renaming its sibling', async ({ page }) => {
  const host = server = await startServer()
  const rootId = 'live-name-root'
  const forkId = 'live-name-fork'
  const data = { harness: 'omp', business: false, cwd: host.cwd }
  const root = await registerAgent(host, rootId, { ...data, sessionName: 'Original name' })
  const rename = async (connection: AgentConnection, sessionName: string | null) => {
    const reply = await postAsAgent(host, '/api/sessions/events', connection, { kind: 'heartbeat', data: { sessionName } })
    expect(reply.status).toBe(200)
  }
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  const cards = page.getByTestId('session-name')
  await expect(cards).toHaveText(['Original name'])
  const fork = await registerAgent(host, forkId, {
    ...data, sessionName: 'New branch', forkSources: [{ kind: 'fork', sessionId: forkId, parentSessionId: rootId }],
  })
  expect(fork.agentId).toBe(root.agentId)
  await expect(cards).toHaveText(['Original name', 'New branch'])
  await rename(fork, 'Current name')
  await expect(cards).toHaveText(['Original name', 'Current name'])
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const row = page.getByRole('group', { name: 'Agent 历史目录' }).getByRole('article')
  const title = row.locator('.history-name')
  const records = row.getByRole('listitem').locator('strong')
  await expect(title).toHaveText('Current name')
  await expect(records).toHaveCount(2)
  await row.getByRole('button', { name: '新增备注' }).click()
  await row.getByRole('textbox').fill('Unsent memo')
  await rename(root, 'Older renamed')
  await expect(records.filter({ hasText: 'Older renamed' })).toBeVisible()
  await expect(title).toHaveText('Current name')
  await rename(fork, null)
  await expect(title).toHaveText(forkId)
  await expect(records.filter({ hasText: forkId })).toBeVisible()
  await rename(fork, 'Renamed again')
  await expect(title).toHaveText('Renamed again')
  await expect(records.filter({ hasText: 'Renamed again' })).toBeVisible()
  await expect(row.getByRole('textbox')).toHaveValue('Unsent memo')
  await page.getByRole('tab', { name: '当前会话' }).click()
  await expect(cards).toHaveText(['Older renamed', 'Renamed again'])
})

test('session-identity-fork-groups: P12 P13 P14 P47 groups, separate ungrouped rows and shared memo after reload', async ({ page }, info) => {
  const host = server = await startServer({ herdr: {} })
  const root = path.dirname(host.configPath)
  const registration = (sessionId: string, sessionName: string) => {
    const cwd = path.join(root, sessionId)
    const sessionFile = path.join(cwd, 'session.jsonl')
    fs.mkdirSync(cwd)
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', id: sessionId, cwd }) + '\n')
    return { harness: 'omp', cwd, sessionName, sessionFile }
  }
  const main = registration('memo-main', 'Main branch')
  const first = await registerAgent(host, 'memo-main', main)
  await retireAgent(host, first)
  const fork = registration('memo-fork', 'Edited branch')
  const branch = await registerAgent(host, 'memo-fork', {
    ...fork, forkSources: [{ kind: 'fork', sessionId: 'memo-fork', parentSessionId: 'memo-main' }],
  })
  expect(branch.agentId).toBe(first.agentId)
  const other = await registerAgent(host, 'other-root', registration('other-root', 'Other group'))
  for (const sessionId of ['unresolved-one', 'unresolved-two']) {
    const reply = await fetch(`${host.baseURL}/api/sessions/events`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        kind: 'register', sessionId, data: { ...registration(sessionId, sessionId), forkSources: [{ kind: 'unknown', sessionId }] },
      }),
    })
    expect(reply.status).toBe(409)
    expect((await reply.json()).code).toBe('session-ungrouped')
  }

  const tokens = [first.token, branch.token, other.token]
  const containsCredential = (text: string) => tokens.some(token => text.includes(token))
  const browserDiagnostics: string[] = []
  page.on('console', message => browserDiagnostics.push(message.text()))
  page.on('pageerror', error => browserDiagnostics.push(error.message))
  const read = async () => {
    const reply = await apiRequest(page.request, 'GET', `${host.baseURL}/api/agents/history`)
    expect(reply.ok()).toBe(true)
    const text = await reply.text()
    expect(containsCredential(text), 'history response exposes a registration credential').toBe(false)
    return JSON.parse(text).sessions
  }
  const before = await read()
  const group = before.find((entry: { agentId?: string }) => entry.agentId === first.agentId)
  expect(group.records.map((record: { sessionId: string }) => record.sessionId).sort()).toEqual(['memo-fork', 'memo-main'])
  expect(before.filter((entry: { agentId?: string }) => entry.agentId === undefined).map((entry: { records: { sessionId: string }[] }) => entry.records.map(record => record.sessionId))).toEqual(expect.arrayContaining([['unresolved-one'], ['unresolved-two']]))

  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const table = page.getByRole('group', { name: 'Agent 历史目录' })
  const row = table.getByRole('article', { name: 'Edited branch', exact: true })
  await expect(table.getByRole('article')).toHaveCount(4)
  for (const record of [main, fork]) {
    const item = row.getByRole('listitem').filter({ hasText: record.sessionName })
    await expect(item.getByText(record.cwd, { exact: true })).toBeVisible()
    const file = item.getByText(record.sessionFile, { exact: true })
    await expect(file).toBeHidden()
    await item.getByText('会话详情', { exact: true }).click()
    await expect(file).toBeVisible()
  }
  for (const name of ['unresolved-one', 'unresolved-two']) {
    const standalone = table.getByRole('article').filter({ has: page.getByText(name, { exact: true }) })
    await expect(standalone.getByRole('listitem')).toHaveCount(1)
    await expect(standalone.locator('.history-name')).toHaveText(name)
    await expect(standalone.getByRole('button', { name: '新增备注' })).toHaveCount(0)
  }

  await row.getByRole('button', { name: '新增备注' }).click()
  const memo = 'Shared for both branches\n第二行'
  await row.getByRole('textbox').fill(memo)
  await row.getByRole('button', { name: '保存', exact: true }).click()
  await expect(row.locator('.history-memo__text')).toHaveText(memo)
  const after = await read()
  expect(after.find((entry: { agentId?: string }) => entry.agentId === first.agentId)).toEqual({ ...group, memo })
  expect(after.filter((entry: { agentId?: string }) => entry.agentId !== first.agentId)).toEqual(before.filter((entry: { agentId?: string }) => entry.agentId !== first.agentId))
  await page.reload()
  await clickMainTab(page, 'agent')
  await expect(row.locator('.history-memo__text')).toHaveText(memo)
  await expect(row.getByRole('listitem')).toHaveCount(2)
  expect(containsCredential(await page.content()), 'history page exposes a registration credential').toBe(false)
  expect(containsCredential(browserDiagnostics.join('\n') + host.diagnostics()), 'diagnostics expose a registration credential').toBe(false)
  await page.screenshot({ path: info.outputPath('grouped-history-memo-reloaded.png'), fullPage: true })
})

test('the saved Agent title survives different native names and memo edits', async ({ page }, info) => {
  const host = server = await startServer({ herdr: {} })
  const agent = { agentId: 'recovered-agent', title: 'Agent display title', rootless: true }
  seedHistory(host, [
    historyAgent({ sessionId: 'native-a', harness: 'omp', sessionName: 'Native A', firstRecordedAt: 100, cwd: 'C:/branch/a', sourceTaskId: 'first-task' }, agent),
    historyAgent({ sessionId: 'native-b', harness: 'pi', sessionName: 'Native B', firstRecordedAt: 101, cwd: 'C:/branch/b' }, agent),
  ])
  const before = historySnapshot(host)
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const table = page.getByRole('group', { name: 'Agent 历史目录' })
  const row = table.getByRole('article', { name: agent.title, exact: true })
  await expect(row.locator('.history-name')).toHaveText(agent.title)
  await expect(row.locator('[data-label="Workspace"]')).toHaveCount(0)
  await expect(row.getByRole('listitem')).toHaveCount(2)
  const group = (await (await apiRequest(page.request, 'GET', host.baseURL + '/api/agents/history')).json()).sessions[0]
  expect(['omp', 'pi']).toContain(group.harness)
  await expect(row.locator('.history-harness')).toHaveText(group.records.map((record: { harness: string }) => record.harness.toUpperCase()))
  for (const key of ['cwd', 'sourceTaskId', 'launchOptions', 'nameFromDock']) expect(group).not.toHaveProperty(key)
  expect(group.records).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: 'native-a', harness: 'omp', sourceTaskId: 'first-task', cwd: 'C:/branch/a' }),
    expect.objectContaining({ sessionId: 'native-b', harness: 'pi', cwd: 'C:/branch/b' }),
  ]))
  await row.getByRole('button', { name: '新增备注' }).click()
  await row.getByRole('textbox').fill('Memo after recovery')
  await row.getByRole('button', { name: '保存', exact: true }).click()
  await expect(row.locator('.history-memo__text')).toHaveText('Memo after recovery')
  const saved = historySnapshot(host)
  expect(saved.agents).toEqual([{ ...before.agents[0], memo: 'Memo after recovery', root_harness: null, root_session_id: null }])
  expect(saved.sessions).toEqual(before.sessions)
  await page.reload()
  await clickMainTab(page, 'agent')
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(row.locator('.history-name')).toHaveText(agent.title)
    await expect(row.locator('[data-label="Workspace"]')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(`unified-agent-metadata-${width}.png`), fullPage: true })
  }
})

test('ordinary same-Agent sessions retain independent cards and Resume availability', async ({ page }, info) => {
  const host = server = await startServer({ herdr: {} })
  const directory = path.dirname(host.configPath)
  const registration = (sessionId: string, sessionName: string) => {
    const cwd = path.join(directory, sessionId)
    const sessionFile = path.join(cwd, 'session.jsonl')
    fs.mkdirSync(cwd)
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', id: sessionId, cwd }) + '\n')
    return { harness: 'omp', business: false, cwd, sessionName, sessionFile }
  }
  const main = await registerAgent(host, 'scope-root', registration('scope-root', 'Scope root'))
  const fork = await registerAgent(host, 'scope-fork', {
    ...registration('scope-fork', 'Scope fork'),
    forkSources: [{ kind: 'fork', sessionId: 'scope-fork', parentSessionId: 'scope-root' }],
  })
  const available = await registerAgent(host, 'scope-available', {
    ...registration('scope-available', 'Scope available'),
    forkSources: [{ kind: 'fork', sessionId: 'scope-available', parentSessionId: 'scope-root' }],
  })
  expect(fork.agentId).toBe(main.agentId)
  expect(available.agentId).toBe(main.agentId)
  await retireAgent(host, available)
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  await expect(page.getByTestId('session-card')).toHaveCount(2)
  for (const toggle of await page.getByTestId('session-details-toggle').all()) await toggle.click()
  await expect(page.getByTestId('session-native-id')).toHaveText(['scope-root', 'scope-fork'])
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const row = page.getByRole('group', { name: 'Agent 历史目录' }).getByRole('article').filter({ has: page.getByText('Scope root', { exact: true }) })
  const resume = (name: string) => row.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) }).getByRole('button', { name: 'Resume' })
  await expect(resume('Scope root')).toBeDisabled()
  await expect(resume('Scope fork')).toBeDisabled()
  await expect(resume('Scope available')).toBeEnabled()
  await retireAgent(host, main)
  await expect(resume('Scope root')).toBeEnabled()
  await expect(resume('Scope fork')).toBeDisabled()
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(resume('Scope available')).toBeEnabled()
    await page.screenshot({ path: info.outputPath(`ordinary-session-scope-${width}.png`), fullPage: true })
  }
})
