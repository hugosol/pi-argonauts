import { chromium, test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { withPreviewSample } from '../agents/previewSample'
import { launchReceiver } from '../support/launchReceiver'
import { postAsAgent, registerAgent, retireAgent, startLoopbackHttpServer, startServer, type AgentConnection, type E2EServer, type LoopbackServer } from '../support/support'
import { activate, clickMainTab } from '../support/ui'

let host: E2EServer
let receiver: LoopbackServer | undefined
const peers: (AgentConnection & {sessionId: string})[] = []
const route = '/api/sessions/conversation'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const card = (page: Page, harness: string) => page.locator(`[data-testid=session-card][data-harness=${harness}]`)
const side = (page: Page, harness: string) => page.locator(`.session-reader-sidebar button[data-harness=${harness}]`)
const entry = (id: string, parentId: string | null, text: string, role = 'assistant') => JSON.stringify({
  type: 'message', id, parentId, timestamp: '2026-12-17T09:30:00Z', message: {role, content: [{type: 'text', text}]},
}) + '\n'
const file = (name: string) => path.join(host.cwd, `${name}.jsonl`)
const header = (id: string) => JSON.stringify({ type: 'session', version: 3, id, cwd: host.cwd }) + '\n'

async function join(harness: 'pi' | 'omp', text: string, sessionId = 'shared', parent?: string) {
  const sessionFile = file(`${harness}-${sessionId}`)
  fs.writeFileSync(sessionFile, header(sessionId) + text)
  const connection = await registerAgent(host, sessionId, {
    harness, sessionName: `${harness} · ${sessionId}`, sessionFile, cwd: host.cwd,
    inputPort: Number(new URL(receiver!.baseURL).port),
    ...(parent ? { forkSources: [{kind: 'fork', sessionId, parentSessionId: parent}] } : {}),
  })
  peers.push({ ...connection, sessionId })
  return connection
}

async function open(page: Page, touch = false) {
  await page.goto(host.baseURL)
  await clickMainTab(page, 'agent', touch)
  const start = page.url()
  await activate(card(page, 'pi').getByRole('button', { name: '对话' }), touch)
  await expect(page.locator('.session-reader')).toHaveAttribute('data-harness', 'pi')
  expect(page.url()).toBe(start)
  return start
}

const inputs = () => host.herdrCalls().filter(call => call.kind === 'connect_input')
async function report(agent: AgentConnection, value: string, roundSequence: number) {
  const response = await postAsAgent(host, '/api/sessions/events', agent, { kind: 'state', data: { value, roundSequence } })
  expect(response.status).toBe(200)
}

test.beforeEach(async () => {
  host = await startServer()
  host.setHerdrBehavior({})
  receiver = await startLoopbackHttpServer(launchReceiver(path.join(host.cwd, 'herdr'), peers))
})
test.afterEach(async () => {
  await Promise.all([receiver?.close(), host?.cleanup()])
  receiver = undefined
  peers.length = 0
})

test('offline Agent history selects individual forks and ungrouped records without a launch', async ({page}) => {
  const root = await join('pi', entry('u', null, '原问题', 'user'), 'main')
  const fork = await join('pi', entry('f', null, '分支回答'), 'fork', 'main')
  expect(fork.agentId).toBe(root.agentId)
  await retireAgent(host, root)
  await retireAgent(host, fork)
  const sessionFile = file('ungrouped')
  fs.writeFileSync(sessionFile, header('solo') + entry('s', null, '未分组回答'))
  const saved = await fetch(host.baseURL + '/api/sessions/events', { method: 'POST', headers: {'content-type':'application/json'},
    body: JSON.stringify({kind: 'register', sessionId: 'solo', data: {cwd: host.cwd, harness: 'omp', sessionFile}}) })
  expect(saved.status).toBe(409)
  await join('omp', entry('live', null, '不要自动选择'))
  await page.goto(host.baseURL)
  await clickMainTab(page, 'agent')
  await button(page, '查看 Agent 历史').click()
  const start = page.url()
  for (const [name, text] of [['pi · main', '原问题'], ['pi · fork', '分支回答'], ['solo', '未分组回答']]) {
    const row = page.getByRole('listitem').filter({has: page.getByText(name, {exact: true})})
    await row.getByRole('button', {name: '对话'}).click()
    await expect(page.locator('.session-reader-messages article')).toHaveCount(1)
    await expect(page.locator('.session-reader-messages')).toContainText(text)
    await expect(side(page, 'pi')).toHaveCount(0)
    await expect(side(page, 'omp')).toHaveCount(1)
    await expect(button(page, '发送')).toBeDisabled()
    expect(page.url()).toBe(start)
    await button(page, '返回').click()
    await expect(row).toBeVisible()
  }
  expect(host.herdrCalls()).toEqual([])
})

for (const touch of [false, true]) test.describe(touch ? 'touch' : 'desktop', () => {
  test.use(touch ? { hasTouch: true, isMobile: true, viewport: {width: 390, height: 844} } : {})
  test('read long answers, switch same-id sessions, edit multiline text and submit only by button', async ({page}, info) => {
    const intro = Array.from({length: 85}, (_, i) => entry(`m${i}`, i ? `m${i-1}` : null, `第 ${i} 条 · 核对本次发布的原生会话记录。`, i % 2 ? 'assistant' : 'user')).join('')
    const sample = `## 发布检查\n\n| 环境 | 检查项 | 说明 | 结果 |\n|---|---|---|---|\n| Windows | NativeSessionReader | 保存原始问答并核对所选分支 | 通过 |\n\n\`\`\`html\n<div style="background:#e7eadb;color:#233823;padding:16px;border-left:4px solid #73974f">已保存完整分支 · 允许继续阅读</div>\n\`\`\`\n\n\`\`\`svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 60"><path d="M20 30H340" stroke="#647260"/><circle cx="20" cy="30" r="9" fill="#457952"/><circle cx="340" cy="30" r="9" fill="#457952"/><text x="130" y="20">分支核验完成</text></svg>\n\`\`\``
    const pi = await join('pi', intro + entry('summary', 'm84', sample))
    const omp = await join('omp', entry('other', null, '另一条原生回答'))
    await report(pi, 'awaiting-input', 1)
    await report(omp, 'working', 2)
    const start = await open(page, touch)
    const scroll = page.locator('.session-reader-messages')
    const draft = page.getByRole('textbox', {name: '回复'})
    await expect(scroll.locator('article')).toHaveCount(40)
    await expect(scroll.locator('article').first()).toContainText('第 46 条')
    await expect(scroll.getByRole('heading', {name:'发布检查'})).toBeVisible()
    await expect(scroll.locator('iframe')).toHaveCount(2)
    await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (!touch) await page.screenshot({path: info.outputPath('reader-desktop.png')})
    if (!touch) {
      const width = await scroll.evaluate(el => el.clientWidth)
      await button(page, '收起侧栏').click()
      await expect.poll(() => scroll.evaluate(el => el.clientWidth)).toBeGreaterThan(width)
      await button(page, '展开侧栏').click()
    }
    await draft.fill('第一行')
    await draft.press('End')
    await draft.press('Enter')
    await page.keyboard.insertText('第二行')
    await draft.press('Control+Enter')
    await draft.dispatchEvent('keydown', {key:'Enter', isComposing:true})
    expect(inputs()).toEqual([])
    const original = await draft.inputValue()
    expect(original).toContain('第一行\n第二行')
    const switchTo = async (harness: string) => {
      if (touch) await button(page, '切换会话').tap()
      await activate(side(page, harness), touch)
      await expect(page.locator('.session-reader')).toHaveAttribute('data-harness', harness)
      if (touch) await expect(side(page, harness)).toBeHidden()
      expect(page.url()).toBe(start)
    }
    await switchTo('omp')
    await expect(scroll).toContainText('另一条原生回答')
    await expect(draft).toHaveValue('')
    await draft.fill('另一条草稿')
    await switchTo('pi')
    await expect(draft).toHaveValue(original)
    await expect(button(page, '发送')).toBeEnabled()
    if (touch) await page.screenshot({path: info.outputPath('reader-mobile.png')})
    await activate(button(page, '发送'), touch)
    await expect(draft).toHaveValue('')
    expect(inputs()).toMatchObject([{harness: 'pi', sessionId: 'shared', input: original}])
    await expect(scroll).not.toContainText('第一行')
    fs.appendFileSync(file('pi-shared'), entry('echo', 'summary', original, 'user'))
    await activate(button(page, '刷新'), touch)
    await expect(scroll.locator('[data-message-id=echo]')).toBeInViewport()
    await switchTo('omp')
    await expect(draft).toHaveValue('另一条草稿')
    await activate(button(page, '返回'), touch)
    await expect(card(page, 'pi')).toBeVisible()
    await activate(card(page, 'omp').getByRole('button', { name: '对话' }), touch)
    await expect(scroll).toContainText('另一条原生回答')
  })
})

test('reading position survives prepend, refresh and switching, then a persisted fork replaces old pages', async ({page}) => {
  const rows = Array.from({length: 82}, (_, i) => entry(`m${i}`, i ? `m${i-1}` : null, `段落 ${i}\n\n${'阅读定位。'.repeat(35)}`))
  const pi = await join('pi', rows.join(''))
  const omp = await join('omp', entry('other', null, '另一会话'))
  const reads: string[] = []
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname === route) reads.push(url.searchParams.get('harness')!) })
  await open(page)
  const scroll = page.locator('.session-reader-messages')
  const earlier = button(page, '加载更早消息')
  await expect(earlier).toBeEnabled()
  await scroll.focus()
  await page.keyboard.press('Home')
  const anchor = scroll.locator('[data-message-id=m42]')
  await expect(anchor).toBeInViewport()
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0)
  const y = async () => (await anchor.boundingBox())!.y
  const top = await y()
  await earlier.click()
  await expect(scroll.locator('article')).toHaveCount(80)
  await expect.poll(async () => Math.abs(await y() - top)).toBeLessThan(3)
  await report(omp, 'working', 1)
  await expect(side(page, 'omp')).toContainText('工作中')
  expect(reads).not.toContain('omp')
  fs.appendFileSync(file('pi-shared'), entry('extra', 'm81', '追加回答'))
  await report(pi, 'working', 1)
  await expect(scroll).toContainText('追加回答')
  await expect.poll(async () => Math.abs(await y() - top)).toBeLessThan(3)
  await side(page, 'omp').click()
  await expect(scroll).toContainText('另一会话')
  await side(page, 'pi').click()
  await expect(anchor).toBeInViewport()
  await expect.poll(async () => Math.abs(await y() - top)).toBeLessThan(3)
  await earlier.click()
  await expect(scroll.locator('article')).toHaveCount(83)
  await expect(earlier).toHaveCount(0)
  fs.appendFileSync(file('pi-shared'), entry('fork', 'm0', '新分支回答'))
  await button(page, '刷新').click()
  await expect(scroll.locator('article')).toHaveCount(2)
  await expect(scroll).toContainText('新分支回答')
  await expect(scroll).not.toContainText('追加回答')
})

test('round-end reread, offline refresh and re-admission use native files, never a receipt as text', async ({page}) => {
  const pi = await join('pi', entry('q', null, '开始', 'user'))
  const filename = file('pi-shared')
  await report(pi, 'working', 1)
  await open(page)
  const scroll = page.locator('.session-reader-messages')
  await expect(scroll).toContainText('开始')
  const read = () => page.waitForResponse(r => new URL(r.url()).pathname === route && r.request().method() === 'GET')
  const first = read()
  await report(pi, 'awaiting-input', 1)
  expect(await (await first).text()).not.toContain('稍后保存')
  fs.appendFileSync(filename, entry('a', 'q', '稍后保存'))
  await expect(scroll).toContainText('稍后保存')
  fs.appendFileSync(filename, entry('last', 'a', '注销前最后一条'))
  await retireAgent(host, pi)
  await expect(scroll).toContainText('注销前最后一条')
  await expect(button(page, '发送')).toBeDisabled()
  fs.appendFileSync(filename, entry('offline', 'last', '离线后手工刷新'))
  await button(page, '刷新').click()
  await expect(scroll).toContainText('离线后手工刷新')
  const current = await registerAgent(host, 'shared', {cwd:host.cwd, harness:'pi', sessionFile:filename, inputPort:Number(new URL(receiver!.baseURL).port)})
  peers.push({...current, sessionId:'shared'})
  const draft = page.getByRole('textbox', {name: '回复'})
  await draft.fill('保留原文\n第二行')
  for (const [settings, feedback] of [[{reject_input:'拒绝'}, /拒绝|未提交/], [{drop_receipt:true}, /核对/]] as const) {
    host.setHerdrBehavior(settings)
    await button(page, '发送').click()
    await expect(page.locator('.session-reader')).toContainText(feedback)
    await expect(draft).toHaveValue('保留原文\n第二行')
    await expect(scroll).not.toContainText('保留原文')
  }
  fs.appendFileSync(filename, '{bad\n')
  await button(page, '刷新').click()
  await expect(page.locator('.session-reader')).toContainText('损坏')
  await expect(button(page, '发送')).toBeDisabled()
  expect(inputs().map(call => call.input)).toEqual(['保留原文\n第二行','保留原文\n第二行'])
})

test('returning to a hidden tab reads saved text without a session event', async () => {
  await join('pi', entry('q', null, '可见时', 'user'))
  // Playwright's default focus emulation keeps background tabs visible.
  const owned = await chromium.launch({channel: 'chrome', args: [
    '--enable-automation', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  ]})
  try {
    const protocol = await owned.newBrowserCDPSession()
    const command = await protocol.send('Browser.getBrowserCommandLine')
    const profile = command.arguments.find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length)
    const [port, endpoint] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, {noDefaults: true})
    try {
      const context = browser.contexts()[0]
      const page = await context.newPage()
      await open(page)
      const scroll = page.locator('.session-reader-messages')
      await expect(scroll).toContainText('可见时')
      const other = await context.newPage()
      await other.bringToFront()
      await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('hidden')
      fs.appendFileSync(file('pi-shared'), entry('later', 'q', '隐藏时落盘'))
      await page.bringToFront()
      await expect(scroll).toContainText('隐藏时落盘')
    } finally { await browser.close() }
  } finally { await owned.close() }
})

test('same-state SSE recovery reloads the selection without reviving the old admission', async ({page}) => {
  await join('pi', entry('q', null, '重启前', 'user'))
  await open(page)
  const scroll = page.locator('.session-reader-messages')
  await expect(scroll).toContainText('重启前')
  await host.stop()
  await expect(page.locator('.session-reader-heading')).toContainText('状态连接已中断')
  fs.appendFileSync(file('pi-shared'), entry('offline', 'q', '观察中断期间保存'))
  await host.restart()
  await expect(scroll).toContainText('观察中断期间保存')
  await expect(page.locator('.session-reader-heading')).toContainText('已离线')
  await expect(page.getByRole('textbox', {name: '回复'})).not.toBeEditable()
  await host.stop()
  await expect(page.locator('.session-reader-heading')).toContainText('状态连接已中断')
  fs.appendFileSync(file('pi-shared'), entry('again', 'offline', '未重新登记仍可读'))
  await host.restart()
  await expect(scroll).toContainText('未重新登记仍可读')
})

test('a delayed submission cannot change another draft, erase newer text, or duplicate a saved reply', async ({page, context}) => {
  const gate = file('release')
  host.setHerdrBehavior({prompt_gate: {wait_for_file: gate, timeout_ms: 12000}})
  await join('pi', entry('q', null, '原对话'))
  await join('omp', entry('o', null, '另一会话'))
  await open(page)
  const draft = page.getByRole('textbox', {name: '回复'})
  await draft.fill('等回执')
  await button(page, '发送').click()
  await expect.poll(() => inputs().map(call => call.input)).toEqual(['等回执'])
  await draft.fill('已经修改')
  fs.appendFileSync(file('pi-shared'), entry('u', 'q', '等回执', 'user'))
  await button(page, '刷新').click()
  await expect(page.locator('article[data-message-id=u]')).toContainText('等回执')
  await side(page, 'omp').click()
  await draft.fill('乙的消息')
  const complete = page.waitForResponse(r => new URL(r.url()).pathname === route && r.request().method() === 'POST')
  fs.writeFileSync(gate, '')
  expect(await (await complete).json()).toEqual({status: 'submitted'})
  await expect(draft).toHaveValue('乙的消息')
  await side(page, 'pi').click()
  await expect(draft).toHaveValue('已经修改')
  await expect(page.locator('.session-reader-messages article')).toHaveCount(2)
  const independent = await context.newPage()
  try {
    await open(independent)
    await expect(independent.getByRole('textbox', {name: '回复'})).toHaveValue('')
    await expect(independent.locator('article[data-message-id=u]')).toContainText('等回执')
  } finally { await independent.close() }
  await expect(draft).toHaveValue('已经修改')
  expect(inputs()).toHaveLength(1)
})

test('saved images stay between literal input blocks and an image-only answer remains visible', async ({page}) => {
  const picture = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
  const question = [{ type: 'text', text: '看图𠮷' }, picture, { type: 'text', text: '**原文**' }]
  await join('pi', JSON.stringify({ type: 'message', id: 'q', parentId: null, message: { role: 'user', content: question } }) + '\n' +
    JSON.stringify({ type: 'message', id: 'a', parentId: 'q', message: { role: 'assistant', content: [picture] } }) + '\n')
  await open(page)
  const body = page.getByRole('region', { name: '对话正文' })
  for (const name of ['用户', '助手']) {
    const image = body.getByRole('article', { name }).getByRole('img')
    await expect(image).toBeVisible()
    await expect(image).toHaveJSProperty('naturalWidth', 1)
  }
  const input = body.getByRole('article', { name: '用户' })
  await expect(input.locator('p')).toHaveText(['看图𠮷', '**原文**'])
  await expect(input.locator('p + img + p')).toHaveText('**原文**')
})

test('user text stays literal and assistant previews are isolated on the native page', async ({page}, info) => {
  await withPreviewSample(page, async (text, verify) => {
    await join('pi', entry('user', null, text, 'user') + entry('answer', 'user', text))
    await open(page)
    const user = page.locator('article[data-message-id=user]')
    await expect(user).toContainText('## 预览核对')
    await expect(user.locator('iframe, img, a, h2')).toHaveCount(0)
    const answer = page.locator('article[data-message-id=answer]')
    await verify(answer)
    await answer.getByTitle('SVG 预览').last().screenshot({ path: info.outputPath('svg.png') })
    await answer.getByTitle('Mermaid 预览').screenshot({ path: info.outputPath('mermaid.png') })
  })
})
