import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { fetchApi, openApp } from '../support/auth'
import { startLoopbackHttpServer, startServer } from '../support/support'
import { clickMainTab, expectNoHorizontalOverflow, jsonPost } from '../support/ui'

const project = fileURLToPath(new URL('../../../', import.meta.url))
const managed = `[core.agent.pi-durable]
auth_mode = 'managed'
auth_file = '\${core.roots.data}/pi-durable/auth.json'
`

function post(url: string, data: object) {
  return fetchApi(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
}

test('model login changes the next request, keeps other providers and never exposes saved keys', async ({ page }, testInfo) => {
  const first = 'owned-login-first'
  const second = 'owned-login-second'
  const seen: string[] = []
  const server = await startServer()
  const provider = await startLoopbackHttpServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    if (request.url !== '/v1/chat/completions' || JSON.parse(Buffer.concat(chunks).toString()).model !== 'mechanical') {
      response.writeHead(400).end()
      return
    }
    seen.push(request.headers.authorization === `Bearer ${first}` ? 'first' : request.headers.authorization === `Bearer ${second}` ? 'second' : 'unexpected')
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const frame = { id: 'owned', object: 'chat.completion.chunk', created: 1, model: 'mechanical' }
    const answer = { ...frame, choices: [{ index: 0, delta: { role: 'assistant', content: 'Test reply' }, finish_reason: null }] }
    const end = { ...frame, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    response.end(`data: ${JSON.stringify(answer)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`)
  })
  try {
    const directory = path.join(server.dataDirectory, 'pi-durable')
    fs.mkdirSync(directory, { recursive: true })
    const file = path.join(directory, 'auth.json')
    fs.writeFileSync(path.join(directory, 'models.json'), JSON.stringify({ providers: { fixture: {
      api: 'openai-completions', baseUrl: provider.baseURL + '/v1', models: [{ id: 'mechanical' }],
    } } }))
    fs.appendFileSync(server.localConfigPath, `project = ${JSON.stringify(project)}\n[core.agent.harnesses]\npi = 'owned-pi'\n${managed}`)
    await server.restart()
    const url = `${server.baseURL}/api/model-login`
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'login')
    const search = page.getByRole('searchbox', { name: '搜索服务商' })
    await expect(page.getByRole('button', { name: '登录 Codex' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('login-initial.png') })
    await search.fill('fixture')
    await page.getByRole('button', { name: /（fixture）/ }).click()
    await page.getByLabel('API Key', { exact: true }).fill(first)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('保存 API Key').click()
    await expect(button('测试连接')).toBeVisible()
    expect(seen).toEqual([])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).fixture).toMatchObject({ type: 'api_key', key: first })
    await expect(page.locator('body')).not.toContainText(first)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: testInfo.outputPath('login-desktop.png') })
    await button('测试连接').click()
    expect(seen).toEqual([])
    const testResult = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST')
    await button('确认测试').click()
    expect((await testResult).status()).toBe(200)
    expect(seen).toEqual(['first'])
    await expect(page.getByText('fixture/mechanical 连接测试成功。')).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(button('测试连接')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: testInfo.outputPath('login-mobile.png') })

    const agents = `${server.baseURL}/api/agents/console`
    await jsonPost(server.baseURL, '/api/docks', { id: 'login-dock', path: server.cwd })
    const launched = await post(agents, { dockId: 'login-dock', name: 'Login test', model: 'fixture/mechanical' })
    expect(launched.status).toBe(201)
    const { agentId, runId } = await launched.json()
    const agent = `${agents}/${agentId}`
    const snapshot = async () => (await fetchApi(agent)).json()
    expect((await post(url, { action: 'key', provider: 'deepseek', key: 'owned-other' })).status).toBe(200)
    expect((await post(url, { action: 'key', provider: 'fixture', key: second })).status).toBe(200)
    expect((await post(`${agent}/input`, { runId, requestId: 'changed', text: 'Use new credential' })).status).toBe(202)
    await expect.poll(async () => (await snapshot()).messages.some((m: {role: string}) => m.role === 'assistant')).toBe(true)
    expect(seen).toEqual(['first', 'second'])
    const readback = await (await fetchApi(url)).text()
    for (const key of [first, second, 'owned-other']) {
      expect(readback).not.toContain(key)
      expect(server.diagnostics()).not.toContain(key)
    }
    expect((await post(url, { action: 'logout', provider: 'fixture' })).status).toBe(200)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ deepseek: { type: 'api_key', key: 'owned-other' } })
    expect((await post(`${agent}/input`, { runId, requestId: 'removed', text: 'No credential' })).status).toBe(202)
    await expect.poll(async () => (await snapshot()).inputFailure?.requestId).toBe('removed')
    expect((await snapshot()).inputFailure.code).toMatch(/^auth-/)
    expect(seen).toEqual(['first', 'second'])
  } finally {
    await provider.close()
    await server.cleanup()
  }
})

test('Codex browser authorization rejects stale callbacks and permits cancellation without saving', async () => {
  const server = await startServer()
  try {
    fs.appendFileSync(server.localConfigPath, `project = ${JSON.stringify(project)}\n${managed}`)
    await server.restart()
    const endpoint = `${server.baseURL}/api/model-login`
    const start = await post(endpoint, { action: 'codex' })
    expect(start.status).toBe(200)
    const { id, url } = await start.json()
    const authorize = new URL(url)
    expect(authorize.origin).toBe('https://auth.openai.com')
    expect(authorize.searchParams.get('response_type')).toBe('code')
    expect((await post(endpoint, { action: 'codex' })).status).toBe(409)
    expect((await post(endpoint, { action: 'cancel', id: 'stale' })).status).toBe(400)
    expect((await post(endpoint, { action: 'poll', id })).status).toBe(200)
    expect((await post(endpoint, { action: 'cancel', id })).status).toBe(200)
    const next = await (await post(endpoint, { action: 'codex' })).json()
    const callback = new URL(authorize.searchParams.get('redirect_uri')!)
    callback.searchParams.set('code', 'owned-invalid-callback')
    callback.searchParams.set('state', authorize.searchParams.get('state')!)
    expect((await post(endpoint, { action: 'callback', id: next.id, url: callback.href })).status).toBe(200)
    await expect.poll(async () => {
      const response = await post(endpoint, { action: 'poll', id: next.id })
      return (await response.json()).code
    }).toBe('invalid-callback')
    expect(fs.existsSync(path.join(server.dataDirectory, 'pi-durable', 'auth.json'))).toBe(false)
    expect(server.diagnostics()).not.toContain('owned-invalid-callback')
  } finally {
    await server.cleanup()
  }
})

test('switching login mode preserves a borrowed custom file and waits for restart', async ({ page }) => {
  const server = await startServer()
  try {
    const borrowed = path.join(server.cwd, 'private-path', 'mine.json')
    fs.mkdirSync(path.dirname(borrowed))
    const original = JSON.stringify({ deepseek: { type: 'api_key', key: 'owned-borrowed' } })
    fs.writeFileSync(borrowed, original)
    fs.appendFileSync(server.localConfigPath, `project = ${JSON.stringify(project)}\npi_credentials = 'private-path'\n[core.agent.pi-durable]\nauth_file = '\${core.roots.pi_credentials}/mine.json'\n`)
    await server.restart()
    const endpoint = () => `${server.baseURL}/api/model-login`
    const status = async () => (await fetchApi(endpoint())).json()
    expect(await status()).toMatchObject({ mode: 'borrowed', pendingMode: null, problem: null })
    expect((await post(endpoint(), { action: 'logout', provider: 'deepseek' })).status).toBe(403)
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'login')
    await page.getByRole('button', { name: '切换到自管模式' }).click()
    await expect(page.getByRole('button', { name: '撤销切换' })).toBeVisible()
    expect(await status()).toMatchObject({ mode: 'borrowed', pendingMode: 'managed' })
    await page.close()
    await server.restart()
    expect(await status()).toMatchObject({ mode: 'managed', pendingMode: null, problem: null })
    const file = path.join(server.dataDirectory, 'pi-durable', 'auth.json')
    expect(fs.existsSync(file)).toBe(false)
    const key = (key: string) => post(endpoint(), { action: 'key', provider: 'deepseek', key })
    for (const invalid of ['!command', '$API_KEY', '   ']) expect((await key(invalid)).status).toBe(400)
    expect((await key('owned-managed')).status).toBe(200)
    const saved = fs.readFileSync(file, 'utf8')
    expect((await post(endpoint(), { action: 'mode', mode: 'borrowed' })).status).toBe(200)
    await server.restart()
    const restored = await status()
    expect(restored).toMatchObject({ mode: 'borrowed', authFile: null, problem: null })
    expect(JSON.stringify(restored)).not.toContain('private-path')
    expect(restored.providers).toContainEqual(expect.objectContaining({ id: 'deepseek', credential: 'api_key' }))
    expect(fs.readFileSync(file, 'utf8')).toBe(saved)
    expect(fs.readFileSync(borrowed, 'utf8')).toBe(original)
  } finally {
    await server.cleanup()
  }
})
