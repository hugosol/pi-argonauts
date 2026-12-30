import { fetchApi, openApp } from '../../support/auth'
import { managedArgs } from '../../support/fixedSuites'
import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { startServer, writeSuite, type E2EServer } from '../../support/support'
import { clickMainTab, reloadSuiteDefinitions } from '../../support/ui'
import { historyAgent, historySnapshot, seedHistory } from '../../support/history'
import { expectOnlyConnectionTimeChanged } from './resumeHistory'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

async function post(endpoint: string, body: unknown) {
  const response = await fetchApi(`${server!.baseURL}${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(response.ok, await response.clone().text()).toBe(true)
  return response.json()
}
async function resumeOnPage(page: Page, name: string) {
  await openApp(page, server!.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('button', { name: '查看 Agent 历史' }).click()
  const row = page.getByRole('row').filter({ hasText: name })
  const response = page.waitForResponse(r => r.url().endsWith('/api/agents/resume') && r.request().method() === 'POST')
  await row.getByRole('button', { name: 'Resume', exact: true }).click()
  return { row, response: await response }
}
const preset = (harness: string) => ({ name: 'Same name', harness, model: 'default', thinking: 'default', prompt: '' })

// Approved public HTTP, delivered page, real disk/process and CLI adapter seams.
// P7/P15: a fixed-only fallback or a guessed source would expose explicit flags.
// This checks submitted discovery policy, NOT real native extension loading.
for (const harness of ['pi', 'omp'] as const) {
  for (const scenario of ['legacy', 'external', 'deleted']) {
    const behavior = scenario === 'deleted' ? 'restores saved launch options' : 'displays native discovery reason'
    test(`${harness} ${scenario} ${behavior} without binding a decoy Task`, async ({ page }) => {
      server = await startServer({ herdr: {} })
      const root = path.dirname(server.configPath)
      fs.writeFileSync(path.join(root, 'herdr', 'workspaces.json'), JSON.stringify([{ workspace_id: 'w-target', label: path.basename(root) }]))
      const id = `${harness}-independent-discovery-001`
      const file = path.join(root, `${id}.jsonl`)
      fs.writeFileSync(file, `${JSON.stringify({ type: 'session', version: 3, id, cwd: root })}\n`)
      const name = `${harness} ${scenario} history`
      const source = (await post('/api/tasks', preset(harness))).tasks[0].id
      server.setHerdrBehavior({ native_session: { agent: harness, source: `herdr:${harness}`, kind: 'path', value: file } })
      if (scenario === 'legacy') {
        seedHistory(server, [historyAgent({ sessionId: id, sessionName: name, harness, cwd: root, sessionFile: file, firstRecordedAt: 123 })])
      } else if (scenario === 'external') {
        const data = { sessionName: name, harness, cwd: root, sessionFile: file }
        const rejected = await fetch(`${server.baseURL}/api/sessions/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id, kind: 'register', data: { ...data, sourceTaskId: source } }) })
        expect(rejected.status).toBe(400)
        await post('/api/sessions/events', { sessionId: id, kind: 'register', data: { ...data, forkSources: [{ kind: 'root', sessionId: id }] } })
      } else {
        const dock = (await post('/api/docks', { id: 'test/dock', path: root })).docks[0].id
        const preview = await post('/api/agents/preview', { dock, taskId: source })
        const created = await post('/api/agents', { dock, taskId: source, agentNo: preview.agentNo, input: 'INITIAL ONLY' })
        await expect.poll(async () => (await (await fetchApi(`${server!.baseURL}/api/agents/${created.launchId}`)).json()).stage).toBe('succeeded')
        await expect.poll(async () => (await (await fetchApi(`${server!.baseURL}/api/agents/history`)).json()).total).toBe(1)
        expect((await fetchApi(`${server.baseURL}/api/tasks/${source}`, { method: 'DELETE' })).status).toBe(200)
        await post('/api/tasks', preset(harness))
      }
      const before = historySnapshot(server)
      const nativeBefore = fs.readFileSync(file)
      await server.restart()
      const offset = server.herdrCalls().length
      const { row, response } = await resumeOnPage(page, scenario === 'deleted' ? 'Same name' : name)
      expect(response.status()).toBe(200)
      const result = await response.json()
      expect(result.outcome).toBe('restored')
      const status = row.getByRole('status')
      const connect = path.join(root, 'lib', 'extensions', `${harness}-connect-argo.mjs`)
      const args = scenario === 'deleted' ? managedArgs(root, harness) : ['--extension', connect]
      if (scenario === 'deleted') {
        expect(result.degradations ?? []).toEqual([])
        await expect(status).toHaveText('已恢复会话。')
      } else {
        expect(result.degradations).toEqual([expect.objectContaining({ element: 'extensions', reason: expect.stringContaining('缺少来源 Task') })])
        await expect(status).toHaveText('未记录会话环境配置，已使用默认环境恢复。')
      }
      const calls = server.herdrCalls().slice(offset)
      expect(calls.find(call => call.kind === 'agent_start')!.args).toEqual([...args, harness === 'pi' ? '--session' : '--resume', file])
      expect(calls.some(call => ['agent_prompt', 'agent_input'].includes(String(call.kind)))).toBe(false)
      expectOnlyConnectionTimeChanged(server, before, harness, id)
      expect(fs.readFileSync(file)).toEqual(nativeBefore)
      await page.screenshot({ path: test.info().outputPath(`${harness}-${scenario}-native-discovery.png`), fullPage: true })
    })
  }

  // S1 / B1 (P34): corrupt source config is not deletion. The real page
  // must keep the same policy and exact reason after either success or failure.
  for (const mechanism of ['tasks-corrupt', 'tasks-unreadable', 'catalog-parse', 'catalog-unreadable', 'suite-invalid', 'suite-resource']) {
    const missingExtension = mechanism === 'suite-resource'
    const outcome = mechanism === 'suite-invalid' ? 'rejects the damaged Feature' : mechanism.startsWith('tasks') ? 'displays native discovery' : 'keeps explicit Suite settings'
    test(`${harness} ${mechanism} ${outcome} and preserves the source`, async ({ page }) => {
      server = await startServer({ herdr: {} })
      const root = path.dirname(server.configPath)
      fs.writeFileSync(path.join(root, 'herdr', 'workspaces.json'), JSON.stringify([{ workspace_id: 'w-target', label: path.basename(root) }]))
      const invalidSuite = mechanism === 'suite-invalid'
      const suite = invalidSuite || missingExtension ? `original-suite-${harness}` : null
      const entry = path.join(root, 'declared-suite-extension.ts')
      const directory = suite && writeSuite(server, { id: suite, name: 'Original Suite', harness, extensions: [entry] })
      if (suite) {
        fs.writeFileSync(entry, 'export default function () {}\n')
        await reloadSuiteDefinitions(server.baseURL)
      }
      const source = (await post('/api/tasks', { ...preset(harness), suite })).tasks[0].id
      const id = `${harness}-error-independent-001`
      const native = path.join(root, `${id}.jsonl`)
      fs.writeFileSync(native, `${JSON.stringify({ type: 'session', version: 3, id, cwd: root })}\n`)
      seedHistory(server, [historyAgent({ sessionId: id, sessionName: 'Source read error', harness, cwd: root,
        sessionFile: native, firstRecordedAt: 123, sourceTaskId: source })])
      const before = historySnapshot(server)
      const affected = directory ? path.join(directory, 'suite.json') : mechanism.startsWith('tasks') ? server.storageFile : server.metadataFile
      const damaged = '{ independently invalid !!!'
      const authorityBefore = missingExtension ? fs.readFileSync(affected) : null
      const nativeBefore = fs.readFileSync(native)
      if (missingExtension) {
        fs.unlinkSync(entry)
      } else if (mechanism.endsWith('unreadable')) {
        fs.unlinkSync(affected)
        fs.mkdirSync(affected)
        fs.writeFileSync(path.join(affected, 'preserve.txt'), 'Do not repair')
      } else fs.writeFileSync(affected, damaged)
      if (invalidSuite) await reloadSuiteDefinitions(server.baseURL)
      server.setHerdrBehavior({ native_session: { agent: harness, source: `herdr:${harness}`, kind: 'path', value: native } })
      const { row, response } = await resumeOnPage(page, 'Source read error')
      if (invalidSuite) {
        expect(response.status()).toBe(502)
        expect(await response.json()).toMatchObject({ outcome: 'failed', stage: 'settings', code: 'task-suite-invalid' })
        await expect(row.getByRole('alert')).toContainText(`original-suite-${harness}`)
        expect(server.herdrTabs()).toHaveLength(0)
        expect(server.herdrCalls().some(call => ['tab_create', 'agent_start', 'agent_prompt'].includes(String(call.kind)))).toBe(false)
        expect(historySnapshot(server)).toEqual(before)
        expect(fs.readFileSync(native)).toEqual(nativeBefore)
        expect(fs.readFileSync(mechanism.endsWith('unreadable') ? path.join(affected, 'preserve.txt') : affected, 'utf8')).toBe(mechanism.endsWith('unreadable') ? 'Do not repair' : damaged)
        await page.screenshot({ path: test.info().outputPath(`${harness}-${mechanism}.png`), fullPage: true })
        return
      }
      if (missingExtension) {
        expect(response.status()).toBe(200)
        const restored = await response.json()
        expect(restored.outcome).toBe('restored')
        expect(restored.degradations ?? []).toEqual([])
        await expect(row.getByRole('status')).toHaveText('已恢复会话。')
        expect(server.herdrTabs()).toHaveLength(1)
        expect(server.herdrCalls().filter(call => call.kind === 'agent_start')).toEqual([
          expect.objectContaining({ agent_kind: harness, args: expect.arrayContaining(['--no-skills', entry, native]) }),
        ])
        expect(server.herdrCalls().some(call => ['agent_prompt', 'agent_input'].includes(String(call.kind)))).toBe(false)
        expect(fs.readFileSync(affected)).toEqual(authorityBefore)
        expectOnlyConnectionTimeChanged(server, before, harness, id)
        expect(fs.readFileSync(native)).toEqual(nativeBefore)
        await page.screenshot({ path: test.info().outputPath(`${harness}-${mechanism}.png`), fullPage: true })
        return
      }
      expect(response.status()).toBe(200)
      expect((await response.json()).outcome).toBe('restored')
      const managed = mechanism.startsWith('catalog')
      await expect(row.getByRole('status')).toHaveText(managed ? '已恢复会话。' : '无法读取来源 Task，已使用默认环境恢复。')
      expect(server.herdrTabs()).toHaveLength(1)
      const args = managed ? managedArgs(root, harness) : ['--extension', path.join(root, 'lib', 'extensions', `${harness}-connect-argo.mjs`)]
      expect(server.herdrCalls().filter(call => call.kind === 'agent_start').map(call => call.args)).toEqual([[...args, harness === 'pi' ? '--session' : '--resume', native]])
      expect(server.herdrCalls().some(call => ['agent_prompt', 'agent_input'].includes(String(call.kind)))).toBe(false)
      expectOnlyConnectionTimeChanged(server, before, harness, id)
      expect(fs.readFileSync(mechanism.endsWith('unreadable') ? path.join(affected, 'preserve.txt') : affected, 'utf8')).toBe(mechanism.endsWith('unreadable') ? 'Do not repair' : damaged)
      await page.screenshot({ path: test.info().outputPath(`${harness}-${mechanism}.png`), fullPage: true })
    })
  }
}

// P8: workspace changes, failed lookup and restart cannot enrich the persisted history.
test('history reads and page ignore Workspace changes without persistent enrichment', async ({ page }) => {
  server = await startServer({ herdr: {} })
  const root = path.dirname(server.configPath)
  seedHistory(server, [historyAgent({ sessionId: 'read-only-native-001', sessionName: 'Read only legacy', harness: 'pi', cwd: root, firstRecordedAt: 123 })])
  const before = historySnapshot(server)
  for (const label of ['Original name', 'Renamed name', null]) {
    fs.writeFileSync(path.join(root, 'herdr', 'workspaces.json'), JSON.stringify([{ workspace_id: 'w-stable', label: label ?? 'Unavailable' }, { workspace_id: 'decoy', label: 'Original name' }]))
    server.setHerdrBehavior({ fail_workspace_list: label === null })
    await server.restart()
    for (let i = 0; i < 3; i++) {
      const response = await fetchApi(`${server.baseURL}/api/agents/history`)
      expect(response.status).toBe(200)
      const row = (await response.json()).sessions[0].records[0]
      expect(row).not.toHaveProperty("originalWorkspaceId")
      expect(row).not.toHaveProperty("originalWorkspaceName")
    }
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'agent')
    const history = page.getByRole('region', { name: 'Agent 历史' })
    if (!await history.isVisible()) await page.getByRole('button', { name: '查看 Agent 历史' }).click()
    const entry = history.getByRole('row').filter({ hasText: 'Read only legacy' })
    await expect(entry).toBeVisible()
    await expect(entry.locator('[data-label="Workspace"]')).toHaveCount(0)
    await expect(entry).not.toContainText('w-stable')
    expect(historySnapshot(server)).toEqual(before)
    expect(fs.existsSync(server.storageFile)).toBe(false)
  }
  await page.screenshot({ path: test.info().outputPath('read-only-workspace-name-unavailable.png'), fullPage: true })
})
