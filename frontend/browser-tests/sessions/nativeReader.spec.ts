import { openApp, signInRelay } from '../support/auth'
import { chromium, test, expect, type Locator, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { withPreviewSample } from '../agents/previewSample'
import { launchReceiver } from '../support/launchReceiver'
import { postAsAgent, registerAgent, retireAgent, startLoopbackHttpServer, startServer, type AgentConnection, type E2EServer, type LoopbackServer } from '../support/support'
import { activate, clickMainTab, jsonPost, swipe } from '../support/ui'

let host: E2EServer
let receiver: LoopbackServer | undefined
const peers: (AgentConnection & {sessionId: string})[] = []
const route = '/api/sessions/conversation'
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const card = (page: Page, harness: string) => page.locator(`[data-testid=session-card][data-harness=${harness}]`)
const side = (page: Page, harness: string) => page.getByRole('navigation', {name:'会话列表'}).locator(`button[data-harness=${harness}]`)
const entry = (id: string, parentId: string | null, text: string, role = 'assistant') => JSON.stringify({
  type: 'message', id, parentId, timestamp: '2026-12-17T09:30:00Z', message: {role, content: [{type: 'text', text}]},
}) + '\n'
const file = (name: string) => path.join(host.cwd, `${name}.jsonl`)
const header = (id: string, cwd = host.cwd) => JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n'

async function join(harness: 'pi' | 'omp', text: string, sessionId = 'shared', parent?: string, cwd = host.cwd) {
  const sessionFile = file(`${harness}-${sessionId}`)
  fs.writeFileSync(sessionFile, header(sessionId, cwd) + text)
  const connection = await registerAgent(host, sessionId, {
    harness, sessionName: `${harness} · ${sessionId}`, sessionFile, cwd,
    inputPort: Number(new URL(receiver!.baseURL).port),
    ...(parent ? { forkSources: [{kind: 'fork', sessionId, parentSessionId: parent}] } : {}),
  })
  peers.push({ ...connection, sessionId })
  return connection
}

function worktrees() {
  const main = path.join(host.cwd, 'project')
  const linked = path.join(host.cwd, 'review')
  execFileSync('git', ['init', '-q', '-b', 'main', main])
  execFileSync('git', ['-C', main, '-c', 'user.name=Viewer', '-c', 'user.email=viewer@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'feature/list', linked])
  return { main, linked }
}

const viewer = (page: Page) => page.getByRole('tabpanel', { name: 'viewer' })
const liveView = (page: Page, harness: string) => card(page, harness).getByRole('button', { name: 'view', exact: true })

async function viewSession(page: Page, harness: string, touch = false) {
  await clickMainTab(page, 'agent', touch)
  const start = page.url()
  await activate(liveView(page, harness), touch)
  await expect(viewer(page).locator('.session-reader')).toHaveAttribute('data-harness', harness)
  expect(page.url()).toBe(start)
  return start
}

async function open(page: Page, touch = false) {
  await openApp(page, host.baseURL)
  return viewSession(page, 'pi', touch)
}

const workingIndicator = (page: Page) => viewer(page).getByRole('status', {name: '会话工作中'})
async function expectWorkingLeft(page: Page, field: Locator) {
  const working = workingIndicator(page)
  await expect(working).toBeInViewport({ratio: 1})
  const dots = (await working.boundingBox())!
  const input = (await field.boundingBox())!
  const gap = input.x - dots.x - dots.width
  expect(gap).toBeGreaterThanOrEqual(6)
  expect(gap).toBeLessThanOrEqual(12)
  const firstLine = await field.evaluate(el => {
    const css = getComputedStyle(el)
    return parseFloat(css.borderTopWidth) + parseFloat(css.paddingTop) + parseFloat(css.lineHeight) / 2
  })
  expect(Math.abs(dots.y + dots.height / 2 - input.y - firstLine)).toBeLessThan(1)
}

const expectBottom = (scroll: Locator) =>
  expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3)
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
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const start = page.url()
  const records = [['pi · main', '原问题'], ['pi · fork', '分支回答'], ['solo', '未分组回答']]
  for (const [index, [name, text]] of records.entries()) {
    const row = page.getByRole('listitem').filter({has: page.getByText(name, {exact: true})})
    const view = row.getByRole('button', {name: 'view', exact: true})
    await expect(view).toHaveAttribute('aria-pressed', 'false')
    await view.click()
    await expect(viewer(page).locator('.session-reader-messages article')).toHaveCount(1)
    await expect(viewer(page).locator('.session-reader-messages')).toContainText(text)
    const list = viewer(page).getByRole('navigation', { name: '会话列表' })
    await expect(list.locator('button[data-harness]')).toHaveCount(index + 1)
    await expect(list.locator('[aria-current=page]')).toContainText(name)
    await expect(viewer(page).locator('.session-reader-heading')).toContainText('未接入')
    await expect(button(page, '发送')).toBeDisabled()
    expect(page.url()).toBe(start)
    await clickMainTab(page, 'agent')
    await expect(row).toBeVisible()
    await expect(view).toHaveAttribute('aria-pressed', 'true')
  }
  expect(host.herdrCalls()).toEqual([])
})

for (const touch of [false, true]) test.describe(touch ? 'touch' : 'desktop', () => {
  test.use(touch ? { hasTouch: true, isMobile: true, viewport: {width: 390, height: 844} } : {})

  async function refresh(page: Page) {
    if (touch) await button(page, '更多操作').tap()
    await activate(button(touch ? page.getByRole('dialog', { name: '更多操作' }) : viewer(page), '刷新'), touch)
  }

  test('Compact preserves reading anchors and locates retained messages beyond the latest page', async ({page}, info) => {
    const summary = '## 发布计划\n\n- 确认迁移窗口\n- 保留旧配置\n\nQ8：是否回滚？\n\n![示例](./private.png)\n\n```mermaid\ngraph LR; A-->B\n```\n\n```html\n<p>示例</p>\n```'
    const history = Array.from({length: 60}, (_, i) => entry('m' + i, i ? 'm' + (i - 1) : null,
      i === 10 ? '保留起点：先备份配置。' : `第 ${i} 条讨论。请检查更新后的配置，并确认各环境的发布顺序。`, i % 2 ? 'assistant' : 'user')).join('')
    const record = JSON.stringify({type:'compaction', id:'K', parentId:'m59', firstKeptEntryId:'m10', tokensBefore:92000,
      timestamp:'2026-12-17T09:35:00Z', summary}) + '\n'
    await join('pi', history + record + entry('F', 'K', '压缩后的回答。'))
    const requests: string[] = []
    page.on('request', request => requests.push(request.url()))
    await open(page, touch)
    const reader = viewer(page)
    const body = reader.getByRole('region', {name:'对话正文'})
    const article = (id: string) => body.locator(`article[data-message-id="${id}"]`)
    const mode = (name: string) => activate(button(reader, name), touch)
    await expect(button(reader, '当前上下文')).toHaveAttribute('aria-pressed', 'true')
    expect(new URL(requests.find(url => url.includes(route + '?'))!).searchParams.get('view')).toBe('context')
    await mode('完整对话')
    await expect(body.locator('article')).toHaveCount(40)
    await expect(article('m10')).toHaveCount(0)
    await expect(article('m59')).toHaveAttribute('data-kept', 'true')
    await expect(article('F')).not.toHaveAttribute('data-kept', 'true')
    await expect(body.locator('[data-compact-id="K"]')).toHaveCount(1)
    await page.screenshot({path:info.outputPath('before-locate.png')})
    await mode('定位保留起点')
    await expect(article('m10')).toBeInViewport({ratio:0.9})
    await expect(article('m10')).toHaveAttribute('data-kept-start', 'true')
    await expect(body.locator('[data-compact-id="K"]')).toHaveCount(1)
    await page.screenshot({path:info.outputPath('retained-start.png')})
    const top = async () => (await article('m10').boundingBox())!.y - (await body.boundingBox())!.y
    const offset = await top()
    await mode('当前上下文')
    const toggle = button(reader, '压缩摘要')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => Math.abs(await top() - offset)).toBeLessThan(4)
    await body.evaluate(el => { el.scrollTop = 0 })
    await expect(toggle).toBeInViewport()
    await page.screenshot({path:info.outputPath('collapsed.png')})
    const reads = requests.filter(url => url.includes(route)).length
    await activate(toggle, touch)
    const current = reader.locator('.reader-compact-current')
    await expect(current.getByRole('heading', {name:'发布计划'})).toBeVisible()
    await expect(current.locator('img,iframe,article,details,button[aria-label*="批注"]')).toHaveCount(0)
    expect(requests.some(url => url.includes('private.png') || url.includes('/api/conversation-images'))).toBe(false)
    expect(requests.filter(url => url.includes(route))).toHaveLength(reads)
    await page.screenshot({path:info.outputPath('expanded.png')})
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await mode('完整对话')
    await expect(button(reader, '完整对话')).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(button(reader, '当前上下文')).toHaveAttribute('aria-pressed', 'true')
    expect(inputs()).toEqual([])
  })

  test('Compact refresh keeps independent views, annotations and real-message notifications', async ({page, context}) => {
    const history = Array.from({length: 24}, (_, i) => entry(`m${i}`, i ? `m${i-1}` : null,
      i === 0 ? 'Q2：部署前的决定？' : i === 23 ? 'Q8：最近的决定？' : `讨论 ${i}。请检查本次发布配置及可用的回退方式。`)).join('')
    const record = (id: string, parentId: string, firstKeptEntryId: string) =>
      JSON.stringify({type:'compaction', id, parentId, firstKeptEntryId, summary:`摘要 ${id}`}) + '\n'
    const pi = await join('pi', history + record('K1', 'm23', 'm18'))
    const status = async (timestamp: number, compactSequence: number) => {
      const response = await postAsAgent(host, '/api/sessions/events', pi, {kind:'report', data:{
        timestamp, value:'idle', ready:true, roundSequence:0, compactStatus:'idle', compactSequence,
      }})
      expect(response.ok).toBe(true)
    }
    await status(1, 1)
    await open(page, touch)
    const peer = await context.newPage()
    await openApp(peer, host.baseURL)
    const reader = viewer(page)
    const body = reader.getByRole('region', {name:'对话正文'})
    const reply = (p: Page) => viewer(p).getByRole('textbox', {name:'回复'})
    await activate(button(reader, '完整对话'), touch)
    await activate(button(reader, 'Q8 批注'), touch)
    await reader.getByRole('textbox', {name:'Q8 批注内容'}).fill('近期')
    await activate(button(reader, '完成'), touch)
    await activate(button(reader, 'Q2 批注'), touch)
    await reader.getByRole('textbox', {name:'Q2 批注内容'}).fill('更早')
    await activate(button(reader, '完成'), touch)
    await expect(button(viewer(peer), '汇总批注 (2)')).toBeEnabled()
    await expect(viewer(peer)).not.toContainText('部署前的决定')
    await body.evaluate(el => { el.scrollTop = 0 })
    await expect(body.locator('article').first()).toBeInViewport()
    if (touch) {
      await body.getByText('讨论 1。', {exact:false}).tap()
      await expect(button(reader, '回到底部')).toBeVisible()
    }
    const read = page.waitForResponse(r => r.url().includes(route + '?'))
    await status(2, 2)
    await read
    fs.appendFileSync(file('pi-shared'), record('K2', 'K1', 'm21'))
    await expect(body.locator('.reader-compact-marker')).toHaveCount(2)
    await expect(viewer(peer).locator('.reader-compact-current')).toHaveAttribute('data-compact-id', 'K2')
    await expect(button(reader, '完整对话')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(reader, '有新消息，回到底部')).toHaveCount(0)
    fs.appendFileSync(file('pi-shared'), entry('F', 'K2', '一条真实回答'))
    await report(pi, 'working', 1)
    await expect(body.locator('article').last()).toContainText('一条真实回答')
    if (touch) await expect(button(reader, '有新消息，回到底部')).toBeVisible()
    await activate(button(reader, '当前上下文'), touch)
    await expect(reader).not.toContainText('部署前的决定')
    await expectBottom(body)
    await activate(button(viewer(peer), '汇总批注 (2)'), touch)
    await expect(reply(page)).toHaveValue('Q2 更早\nQ8 近期\n')
    await report(pi, 'awaiting-input', 1)
    await expect(button(reader, '发送')).toBeEnabled()
    await activate(button(reader, 'Q8 批注'), touch)
    await reader.getByRole('textbox', {name:'Q8 批注内容'}).fill('补充说明')
    await activate(button(reader, '完成'), touch)
    await expect(button(viewer(peer), '汇总批注 (1)')).toBeEnabled()
    await expect(button(viewer(peer), '发送')).toHaveCount(0)
    await reply(peer).press('Control+Enter')
    await expect(reply(peer)).toHaveValue('Q2 更早\nQ8 近期\n')
    await activate(button(viewer(peer), '汇总批注 (1)'), touch)
    await expect(reply(page)).toHaveValue('Q2 更早\nQ8 近期\nQ8 补充说明\n')
    await activate(button(viewer(peer), '发送'), touch)
    await expect(reply(page)).toHaveValue('')
    await expect(button(reader, 'Q8 批注')).toBeVisible()
    await expect(button(viewer(peer), 'Q8 批注')).toBeVisible()
    expect(inputs().map(call => call.input)).toEqual(['Q2 更早\nQ8 近期\nQ8 补充说明\n'])
  })

  test('Compact confirmation releases the page and shared observations outlive the caller', async ({page, context}, info) => {
    const sessionId = 'release'
    const sessionFile = file(sessionId)
    fs.writeFileSync(sessionFile, header(sessionId) + entry('a', null, 'Q1：如何发布？'))
    const agent = await registerAgent(host, sessionId, {harness:'omp', cwd:host.cwd, sessionFile,
      compactModes:['soft','snapcompact'], inputPort:Number(new URL(receiver!.baseURL).port)})
    peers.push({...agent, sessionId})
    let timestamp = 0
    const observe = async (compactStatus: string, compactSequence: number) => {
      const result = await postAsAgent(host, '/api/sessions/events', agent, {kind:'report', data:{
        timestamp:++timestamp, value:'idle', ready:true, roundSequence:0, compactStatus, compactSequence,
        contextUsage:{tokens:80000, contextWindow:128000},
      }})
      expect(result.status).toBe(200)
    }
    await observe('idle', 0)
    const gate = file('confirm')
    host.setHerdrBehavior({prompt_gate:{wait_for_file:gate,timeout_ms:15000}})
    const calls = () => host.herdrCalls().filter(call => call.kind === 'connect_compact')
    await join('pi', entry('p', null, '另一条对话'))
    await openApp(page, host.baseURL)
    await viewSession(page, 'omp', touch)
    const dialog = page.getByRole('dialog', {name:'压缩上下文'})
    const confirm = async () => {
      if (touch) await page.getByRole('button', {name:/^上下文/}).tap()
      await activate(button(page, 'compact'), touch)
      await expect(dialog.getByRole('radio', {name:/SnapCompact/})).toBeChecked()
    }
    await confirm()
    await page.screenshot({path:info.outputPath('confirm.png')})
    await activate(dialog.getByRole('radio', {name:/Soft/}), touch)
    await expect(dialog.getByRole('radio', {name:/Soft/})).toBeChecked()
    await activate(button(dialog, '取消'), touch)
    expect(calls()).toEqual([])
    await confirm()
    await activate(button(dialog, '确认压缩'), touch)
    await expect(dialog).toHaveCount(0)
    await expect.poll(calls).toEqual([expect.objectContaining({harness:'omp',sessionId,mode:'snapcompact'})])
    const reply = (p: Page) => viewer(p).getByRole('textbox', {name:'回复'})
    await reply(page).fill('等待期间编辑')
    await observe('compacting', 0)
    await expect(button(viewer(page), '发送')).toBeDisabled()
    await page.screenshot({path:info.outputPath('compacting.png')})
    const peer = await context.newPage()
    await openApp(peer, host.baseURL)
    await expect(reply(peer)).toHaveValue('等待期间编辑')
    await expect(button(viewer(peer), '发送')).toBeDisabled()
    await expect(viewer(peer)).toContainText('压缩中')
    await peer.screenshot({path:info.outputPath('peer.png')})
    await viewSession(page, 'pi', touch)
    await reply(page).fill('另一会话的草稿')
    await expect(button(viewer(page), '发送')).toBeEnabled()
    await page.screenshot({path:info.outputPath('other-session.png')})
    fs.writeFileSync(gate, '')
    await page.close()
    await observe('compacting', 0)
    await expect(button(viewer(peer), '发送')).toBeDisabled()
    await observe('idle', 1)
    await expect(button(viewer(peer), '发送')).toBeEnabled()
    await expect(reply(peer)).toHaveValue('等待期间编辑')
    await expect(button(viewer(peer), '完整对话')).toHaveCount(0)
    expect(calls()).toHaveLength(1)
    expect(inputs()).toEqual([])
  })

  test('Compact Pi keeps explicit refusals distinct from a lost receipt', async ({page}, info) => {
    const sessionId = 'review'
    const sessionFile = file(sessionId)
    fs.writeFileSync(sessionFile, header(sessionId) + entry('a', null, '请继续阅读原始讨论。'))
    const agent = await registerAgent(host, sessionId, {harness:'pi', cwd:host.cwd, sessionFile,
      compactModes:['default'], inputPort:Number(new URL(receiver!.baseURL).port)})
    peers.push({...agent, sessionId})
    await report(agent, 'working', 1)
    await open(page, touch)
    const reader = viewer(page)
    if (touch) await page.getByRole('button', {name:/^上下文/}).tap()
    await expect(button(page, 'compact')).toBeDisabled()
    await page.screenshot({path:info.outputPath('working.png')})
    await report(agent, 'awaiting-input', 1)
    for (const [index, expected] of ['拒绝', '无法确认'].entries()) {
      host.setHerdrBehavior(index ? {drop_receipt:true} : {reject_input:'Already compacted'})
      if (touch && index) await page.getByRole('button', {name:/^上下文/}).tap()
      await activate(button(page, 'compact'), touch)
      const dialog = page.getByRole('dialog', {name:'压缩上下文'})
      await expect(dialog.getByRole('radio')).toHaveCount(0)
      await expect(dialog).toContainText('完整对话')
      await activate(button(dialog, '确认压缩'), touch)
      await expect(page.getByRole('alert')).toContainText(expected)
      if (!index) await expect(page.getByRole('alert')).toContainText('Already compacted')
      await expect(page.locator('.reader-context .toast')).toHaveCSS('opacity', '1')
      await expect(page.getByRole('alert')).toBeInViewport({ratio:1})
      await page.screenshot({path:info.outputPath(index ? 'unknown.png' : 'rejected.png')})
    }
    expect(host.herdrCalls().map(call => [call.kind, call.mode])).toEqual([
      ['connect_compact','default'], ['connect_compact','default'],
    ])
    await expect(button(reader, '完整对话')).toHaveCount(0)
  })

  test('parallel worktrees isolate answers, branch changes, collection and submission', async ({ page }, info) => {
    const { main, linked } = worktrees()
    const history = entry('root', null, 'Q1：开始吗？') + entry('tip', 'root', 'Q2：合并吗？')
    const original = await join('pi', history, 'dev1', undefined, main)
    const fork = await join('pi', history, 'dev2', 'dev1', linked)
    expect(fork.agentId).toBe(original.agentId)
    for (const sessionId of ['dev2', 'dev1']) {
      await jsonPost(host.baseURL, '/api/sessions/viewer', { action: 'open', harness: 'pi', sessionId, displayName: sessionId })
    }
    await openApp(page, host.baseURL)
    const reader = viewer(page)
    const reply = reader.getByRole('textbox', {name: '回复'})
    const send = button(reader, '发送')
    async function select(id: string) {
      if (touch) await button(page, '切换会话').tap()
      await activate(side(page, 'pi').filter({hasText:id}), touch)
    }
    async function answer(label: string, text: string) {
      await activate(button(reader, label + ' 批注'), touch)
      const field = reader.getByRole('textbox', {name:label + ' 批注内容'})
      await field.fill(text)
      await field.press('Escape')
    }
    await reply.fill('主线')
    await answer('Q1', '开始')
    await answer('Q2', '暂缓')
    await expect(button(reader, '汇总批注 (2)')).toBeVisible()
    await select('dev2')
    await expect(reply).toHaveValue('')
    await reply.fill('复核')
    await expect(send).toBeEnabled()
    await answer('Q2', '通过')
    await select('dev1')
    await expect(reply).toHaveValue('主线')
    await expect(button(reader, '汇总批注 (2)')).toBeVisible()
    fs.appendFileSync(file('pi-dev1'), entry('alt', 'root', '新分支'))
    await refresh(page)
    await expect(reader).toContainText('新分支')
    const collect = button(reader, '汇总批注 (1)')
    await expect(collect).toBeInViewport({ ratio: 1 })
    await expect(send).toHaveCount(0)
    await reply.press('Control+Enter')
    await expect(reply).toHaveValue('主线')
    await page.screenshot({path:info.outputPath('pending.png')})
    if (touch) await button(reader, '全屏编辑').tap()
    await expect(send).toHaveCount(0)
    await activate(collect, touch)
    await expect(reply).toHaveValue('主线\nQ1 开始\n')
    await expect(send).toBeEnabled()
    await reply.press('Control+Enter')
    await expect(reply).toHaveValue('')
    await select('dev2')
    await expect(reply).toHaveValue('复核')
    await expect(button(reader, 'Q2 已批注')).toBeVisible()
    await activate(collect, touch)
    await expect(reply).toHaveValue('复核\nQ2 通过\n')
    await activate(send, touch)
    await expect(reply).toHaveValue('')
    expect(inputs()).toMatchObject([
      {sessionId:'dev1', input:'主线\nQ1 开始\n'},
      {sessionId:'dev2', input:'复核\nQ2 通过\n'},
    ])
  })

  test('viewer groups native titles by state and marks registered Dock types', async ({ page }, info) => {
    const { main, linked } = worktrees()
    const folder = path.join(host.cwd, 'notes')
    const child = path.join(folder, 'drafts')
    const missing = path.join(host.cwd, 'archive')
    fs.mkdirSync(child, { recursive: true })
    fs.mkdirSync(missing)
    await jsonPost(host.baseURL, '/api/docks', { id: 'team/pi-argonauts', path: main, groupId: null })
    await jsonPost(host.baseURL, '/api/docks', { id: 'team/pi-argonauts-dev1', path: linked, groupId: null })
    await jsonPost(host.baseURL, '/api/docks', { id: 'team/notes', path: folder, groupId: null })
    await jsonPost(host.baseURL, '/api/docks', { id: 'team/archive', path: missing, groupId: null })
    for (const [sessionId, harness, cwd, sessionName, state] of [
      ['drafts', 'pi', child, '整理临时草稿', 'offline'],
      ['missing', 'pi', missing, '查看旧项目', 'offline'],
      ['notes', 'pi', folder, '更新项目笔记', 'working'],
      ['archive', 'pi', linked, '整理历史会话记录', 'offline'],
      ['running', 'pi', main, '检查默认工作目录的恢复逻辑', 'working'],
      ['ready', 'omp', linked, '优化 Viewer 会话列表的展示和多工作树切换体验', 'awaiting-input'],
    ]) {
      const sessionFile = file(sessionId)
      fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd }) + '\n' + entry('reply', null, '已整理各个工作树的会话，等待你确认。'))
      const agent = await registerAgent(host, sessionId, { harness, cwd, sessionName, sessionFile })
      if (state === 'offline') await retireAgent(host, agent)
      else await report(agent, state, 1)
      await jsonPost(host.baseURL, '/api/sessions/viewer', { action: 'open', harness, sessionId, displayName: sessionName })
    }
    fs.rmdirSync(missing)
    await openApp(page, host.baseURL)
    const heading = page.locator(touch ? '.mobile-header' : '.session-reader-heading')
    await expect(heading.locator('.suite-flag[data-host=omp]')).toBeVisible()
    if (touch) {
      await button(page, '切换会话').tap()
      await button(page, '展开至全屏').tap()
    }
    const list = page.getByRole('navigation', { name: '会话列表' })
    await expect(list.getByRole('region')).toHaveCount(3)
    const ready = list.getByRole('region', { name: '空闲 / 等待输入' })
    const running = list.getByRole('region', { name: '工作中' })
    const offline = list.getByRole('region', { name: '未接入' })
    await expect(ready.getByText('pi-argonauts-dev1')).toBeVisible()
    await expect(offline.getByText('pi-argonauts-dev1')).toBeVisible()
    await expect(list.getByRole('img', { name: '关联工作树' })).toHaveCount(2)
    await expect(running.getByText('pi-argonauts')).toBeVisible()
    await expect(running.getByRole('button', { name: /pi-argonauts/ }).getByRole('img', { name: 'Git 主工作树' })).toBeVisible()
    await expect(running.getByRole('button', { name: /notes/ }).getByRole('img', { name: '普通目录' })).toBeVisible()
    await expect(offline.getByRole('button', { name: /archive/ }).getByRole('img', { name: 'Dock 类型未知' })).toBeVisible()
    const drafts = offline.getByRole('button', { name: /drafts/ })
    await expect(drafts).toBeVisible()
    await expect(drafts.getByRole('img')).toHaveCount(0)
    await expect(list).not.toContainText(/OMP|PI ·|feature\/list/)
    await expect(list.locator('button[aria-current=page]')).toContainText('优化 Viewer 会话列表的展示和多工作树切换体验')
    await expect.poll(() => list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('viewer.png') })
  })

  test('opening and reloading select the first viewer session even when it is offline', async ({page}) => {
    await join('pi', entry('live', null, '在线会话的回答'))
    const offline = await join('omp', entry('offline', null, '首条离线会话的回答'))
    await retireAgent(host, offline)
    for (const harness of ['pi', 'omp']) {
      await jsonPost(host.baseURL, '/api/sessions/viewer', {
        action: 'open', harness, sessionId: 'shared', displayName: `${harness} · shared`,
      })
    }

    const body = viewer(page).getByRole('region', { name: '对话正文' })
    const heading = touch ? page.locator('.mobile-header') : viewer(page).locator('.session-reader-heading')
    async function expectOfflineSession() {
      await expect(body).toContainText('首条离线会话的回答')
      await expect(heading).toContainText(touch ? '离线' : '未接入')
    }
    await openApp(page, host.baseURL)
    await expectOfflineSession()
    if (touch) await button(page, '切换会话').tap()
    await expect(side(page, 'omp')).toHaveAttribute('aria-current', 'page')
    await activate(side(page, 'pi'), touch)
    await expect(body).toContainText('在线会话的回答')
    await page.reload()
    await expectOfflineSession()
  })

  test('native context follows provider switches and keeps the model window in details', async ({page}, info) => {
    fs.appendFileSync(host.localConfigPath, '\n[core.viewer.context_budget]\nopenai-codex = 272000\ndeepseek = 450000\n')
    await host.restart()
    const pi = await join('pi', entry('a', null, '核对上下文预算'))
    let timestamp = 0
    const usage = async (provider: string, tokens: number, contextWindow = 922_000) => {
      const result = await postAsAgent(host, '/api/sessions/events', pi, { kind: 'report', data: {
        timestamp: ++timestamp, value: 'awaiting-input', ready: true, roundSequence: 1,
        contextUsage: { tokens, contextWindow, provider },
      } })
      expect(result.status).toBe(200)
    }
    await usage('openai-codex', 136_000)
    await open(page, touch)
    const row = page.locator(touch ? '.mobile-header' : '.session-reader-navigation')
    const meter = row.getByRole('button', { name: /^上下文/ })
    await expect(meter).toHaveAccessibleName('上下文 136K / 272K 50.0%')
    await row.screenshot({ path: info.outputPath('budget.png') })
    await activate(meter, touch)
    const details = page.getByRole('tooltip')
    await expect(details).toContainText('136,000 / 272,000')
    await expect(details).toContainText('922,000')
    await expect(details).toContainText('openai-codex')
    await usage('deepseek', 136_000)
    await expect(meter).toHaveAccessibleName('上下文 136K / 450K 30.2%')
    await expect(details).toContainText('deepseek')
    await usage('deepseek', 64_000, 128_000)
    await expect(meter).toHaveAccessibleName('上下文 64K / 128K 50.0%')
    await usage('openai-codex', 300_000)
    await expect(meter).toHaveAccessibleName('上下文 300K / 272K 110.3%')
    await expect(details).toContainText('300,000 / 272,000')
    await page.screenshot({ path: info.outputPath('over-budget.png') })
  })

  test('native context stays beside navigation or above status through updates and disconnects', async ({page}, info) => {
    const pi = await join('pi', entry('a', null, '请核对本次修改。'))
    const usage = async (timestamp: number, tokens: number | null, value = 'awaiting-input') => {
      const result = await postAsAgent(host, '/api/sessions/events', pi, { kind: 'report', data: {
        timestamp, value, ready: true, roundSequence: 1,
        contextUsage: tokens === null ? null : {tokens, contextWindow: 200_000},
      } })
      expect(result.status).toBe(200)
    }
    await usage(1, 82_431, 'working')
    await open(page, touch)
    const row = page.locator(touch ? '.mobile-header' : '.session-reader-navigation')
    const meter = row.getByRole('button', {name: /^上下文/})
    await expect(meter).toHaveAccessibleName('上下文 82.4K / 200K 41.2%')
    const position = (await meter.boundingBox())!
    if (touch) {
      expect((await row.boundingBox())!.height).toBe(48)
      const percent = (await meter.getByText('41.2%').boundingBox())!
      expect(percent.y + percent.height).toBeLessThanOrEqual((await row.getByText('工作中').boundingBox())!.y)
    } else {
      await expect(meter.locator('.context-meter-fill')).toBeVisible()
      await expect(meter).toHaveText(/^82\.4K \/ 200K\s*41\.2%$/, { useInnerText: true })
      const loader = (await row.getByRole('status', {name: '会话工作中'}).boundingBox())!
      expect(position.x).toBeGreaterThan(loader.x + loader.width)
      expect(position.x + position.width).toBeLessThanOrEqual((await button(row, '最近用户回复').boundingBox())!.x)
    }
    await row.screenshot({ path: info.outputPath('context.png') })
    if (touch) {
      const working = workingIndicator(page)
      await expectWorkingLeft(page, viewer(page).getByRole('textbox', {name: '回复'}))
      const animated = () => working.evaluate(el => el.getAnimations({subtree: true}).some(a => a.playState === 'running'))
      await expect.poll(animated).toBe(true)
      await page.screenshot({path: info.outputPath('reply-working.png')})
      await page.emulateMedia({reducedMotion: 'reduce'})
      await expect.poll(animated).toBe(false)
      await expect(working).toBeVisible()
      await page.emulateMedia({reducedMotion: 'no-preference'})
    }
    await activate(meter, touch)
    await expect(page.getByRole('tooltip')).toContainText('82,431 / 200,000')
    await usage(2, null)
    await expect(meter).toHaveAccessibleName('上下文 --')
    await expect(page.getByRole('tooltip')).not.toContainText('82,431')
    await usage(3, 0)
    await expect(meter).toHaveAccessibleName('上下文 0 / 200K 0.0%')
    if (!touch) expect((await meter.boundingBox())!.x).toBe(position.x)
    await retireAgent(host, pi)
    await expect(meter).toHaveAccessibleName(/上次上报$/)
    await expect(row).toContainText('离线')
    await page.reload()
    await expect(meter).toHaveAccessibleName(/0\.0%.*上次上报/)
  })

  test('rich answers keep their source, chapter destinations, selections and annotations', async ({page}, info) => {
    const text = [
      '## 使用 Map 缓存用户信息',
      '先查询 `src/services/user.ts:128` 中的缓存。**命中缓存**时直接返回结果，避免重复查询。',
      '```ts\nconst cache = new Map<string, User>()\nif (cache.has(id)) {\n  return cache.get(id)\n}\n```',
      '> [!TIP]\n> 写入用户资料后，主动清除对应的缓存。',
      '### 缓存策略',
      '| 操作 | 复杂度 |\n| --- | ---: |\n| 查找 | O(1) |',
      '平均查询时间为 $O(1)$。', '$$\nP = \\frac{a}{b}\n$$',
      '::::tabs\n:::tab 读取\n优先读取缓存。\n:::\n:::tab 写入\n写入时失效。\n:::\n::::',
      '### 确认回收时间', '❓ **Q1** **缓存策略**的过期时间', '➡️ 建议采用 5 分钟的过期时间。',
    ].join('\n\n')
    await join('pi', entry('q', null, '如何在 **TypeScript** 中实现用户查询缓存？\n请给出示例。', 'user') + entry('a', 'q', text))
    await open(page, touch)
    const body = viewer(page).getByRole('region', {name:'对话正文'})
    const answer = body.getByRole('article', {name:'助手'})
    const question = body.getByRole('article', {name:'用户'}).locator('p')
    await expect(question).toHaveJSProperty('innerText', '如何在 TypeScript 中实现用户查询缓存？\n请给出示例。')
    await expect(answer.locator('.katex')).toHaveCount(2)
    await expect(answer.locator('pre .token.keyword').first()).toHaveText('const')
    await expect(answer.locator('[data-reader-signal="recommendation"]')).toContainText('建议采用')
    await expect(answer.getByRole('heading', {name:'确认回收时间'})).toBeVisible()
    await body.evaluate(el => { el.scrollTop = 0 })
    await page.screenshot({ path: info.outputPath('rich-reading.png') })
    const menu = answer.locator('details').filter({has: page.locator('summary', {hasText:'目录'})})
    await activate(menu.locator('summary'), touch)
    await activate(button(menu, '缓存策略'), touch)
    await expect(answer.getByRole('heading', {name:'缓存策略'})).toBeInViewport()
    await activate(answer.getByRole('tab', {name:'写入'}), touch)
    await expect(answer.getByText('写入时失效。')).toBeVisible()
    await activate(button(answer, 'Q1 批注'), touch)
    await page.getByRole('textbox', {name:'Q1 批注内容'}).fill('十分钟')
    await activate(button(touch ? viewer(page) : answer, '完成'), touch)
    const messageAction = async (name: string) => {
      if (touch) await button(answer, '消息操作').tap()
      await activate(button(answer, name), touch)
    }
    await messageAction('原文')
    expect(await answer.locator('pre').textContent()).toBe(text)
    await expect(body.getByRole('article', {name:'用户'}).locator('p strong')).toHaveText('TypeScript')
    await messageAction('渲染')
    await expect(answer.getByText('十分钟')).toBeVisible()
    if (touch) await body.evaluate(el => { el.scrollTop = 0 })
    await activate(button(page, '回到底部'), touch)
    await expectBottom(body)
    await page.screenshot({ path: info.outputPath('rich-questions.png') })
    await expect(body).toBeInViewport()
    expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const draft = page.getByRole('textbox', {name:'回复'})
    await draft.fill('已有草稿')
    if (!touch) {
      const word = answer.getByText('命中缓存', {exact:true})
      await word.scrollIntoViewIfNeeded()
      const box = (await word.boundingBox())!
      await page.mouse.move(box.x + 1, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, {steps: 5})
      await page.mouse.up()
      await button(page.getByRole('group', {name: '选中文字'}), '引用').click()
      await expect(draft).toHaveValue('已有草稿\n> 命中缓存\n\n')
    }
    const before = await draft.inputValue()
    await messageAction('引用')
    await expect(draft).toHaveValue(before + (before.endsWith('\n') ? '' : '\n') + text.replace(/^/gm, '> ') + '\n\n')
    expect(inputs()).toEqual([])
  })

  if (touch) test('portrait keyboard, fullscreen editing and Back preserve the reading anchor and draft', async ({page}, info) => {
    const pi = await join('pi', Array.from({ length: 45 }, (_, i) => entry('m'+i, i ? 'm'+(i-1) : null,
      '第 ' + i + ' 条回复。\n\n' + '请核对这条记录，确认后继续。'.repeat(5))).join(''))
    await report(pi, 'awaiting-input', 1)
    await open(page, true)
    const reader = viewer(page)
    const body = reader.getByRole('region', { name: '对话正文' })
    const draft = reader.getByRole('textbox', { name: '回复' })
    const menu = button(page, '切换会话')
    await expect(body.locator('article')).toHaveCount(40)
    await expectBottom(body)
    expect((await body.boundingBox())!.height).toBeGreaterThan(844 * .87)
    await body.evaluate(el => { el.scrollTop = 0 })
    await expect(body.locator('article')).toHaveCount(45)
    const anchor = body.locator('[data-message-id=m5]')
    await expect(anchor).toBeInViewport()
    const offset = async () => (await anchor.boundingBox())!.y - (await body.boundingBox())!.y
    const initial = await offset()
    const keyboard = (height: number) => page.evaluate(height => {
      const viewport = window.visualViewport!
      if (height) Object.defineProperties(viewport, {height: {value:height, configurable:true}, offsetTop:{value:36, configurable:true}})
      else {
        Reflect.deleteProperty(viewport, 'height')
        Reflect.deleteProperty(viewport, 'offsetTop')
      }
      viewport.dispatchEvent(new Event('resize'))
    }, height)
    await draft.tap()
    await keyboard(402)
    await expect(menu).toBeHidden()
    await draft.fill('逐条核对。\n'.repeat(7))
    for (const height of [402, 345, 380]) {
      await keyboard(height)
      for (const control of [draft, button(reader, '发送')]) {
        await expect.poll(() => control.evaluate(el => {
          const box = el.getBoundingClientRect()
          const viewport = window.visualViewport!
          const gap = viewport.offsetTop + viewport.height - box.bottom
          return box.top >= viewport.offsetTop && gap >= 0 && gap < 16
        })).toBe(true)
      }
      await expect.poll(async () => Math.abs(await offset() - initial)).toBeLessThan(3)
      await expect(draft).toBeFocused()
    }
    const before = await body.boundingBox()
    const idleDraft = await draft.boundingBox()
    await report(pi, 'working', 2)
    await expectWorkingLeft(page, draft)
    expect(await draft.boundingBox()).toEqual(idleDraft)
    expect(await body.boundingBox()).toEqual(before)
    await expect.poll(async () => Math.abs(await offset() - initial)).toBeLessThan(3)
    await page.screenshot({path: info.outputPath('portrait-keyboard.png')})
    await button(reader, '全屏编辑').tap()
    await expect(body).toBeHidden()
    await expect(draft).toBeFocused()
    await expectWorkingLeft(page, draft)
    const fullscreenDraft = await draft.boundingBox()
    await page.screenshot({path: info.outputPath('fullscreen-working.png')})
    await report(pi, 'awaiting-input', 2)
    await expect(workingIndicator(page)).toBeHidden()
    expect(await draft.boundingBox()).toEqual(fullscreenDraft)
    await draft.fill('保留输入和光标')
    await draft.press('ArrowLeft')
    const caret = await draft.evaluate(el => (el as HTMLTextAreaElement).selectionStart)
    await button(reader, '收起').tap()
    await expect(body).toBeVisible()
    await expect(draft).toHaveJSProperty('selectionStart', caret)
    await expect.poll(async () => Math.abs(await offset() - initial)).toBeLessThan(3)
    await keyboard(0)
    await expect(menu).toBeVisible()
    await button(reader, '全屏编辑').tap()
    await expect(body).toBeHidden()
    await page.goBack()
    await expect(body).toBeVisible()
    await expect(draft).toHaveValue('保留输入和光标')
    await menu.tap()
    const sheet = page.getByRole('dialog', {name:'会话列表'})
    await expect(sheet).toBeVisible()
    const half = (await sheet.boundingBox())!.height
    await button(sheet, '展开至全屏').tap()
    await expect.poll(async () => (await sheet.boundingBox())!.height).toBeGreaterThan(half * 1.8)
    await page.goBack()
    await expect(sheet).toBeHidden()
    await menu.tap()
    await expect(button(sheet, '切换至半屏')).toBeVisible()
    await swipe(button(sheet, '切换至半屏'), { y: 100 })
    await expect.poll(async () => (await sheet.boundingBox())!.height).toBeCloseTo(half, 0)
    await swipe(button(sheet, '展开至全屏'), { y: 100 })
    await expect(sheet).toBeHidden()
    await expect(menu).toBeFocused()
    fs.appendFileSync(file('pi-shared'), entry('new', 'm44', '新增回复'))
    await report(pi, 'working', 3)
    await expect(button(reader, '有新消息，回到底部')).toBeVisible()
    await expect.poll(async () => Math.abs(await offset() - initial)).toBeLessThan(3)
    await report(pi, 'awaiting-input', 3)
    await draft.tap()
    await button(reader, '发送').tap()
    await expect(draft).toHaveValue('')
    await expect(draft).not.toBeFocused()
    await expectBottom(body)
  })

  if (touch) test('mobile session switching restores expanded code, outline and notes without focusing the keyboard', async ({page}) => {
    const text = ['## 操作说明', '### 示例', '```txt\n' + '例子\n'.repeat(35) + '```', '### 核对', 'Q1：是否保留？'].join('\n\n')
    await join('pi', entry('a', null, text))
    await join('omp', entry('a', null, '第二个会话'))
    await open(page, true)
    const reader = viewer(page)
    const outline = reader.locator('details').filter({has: page.locator('summary', {hasText:'目录'})})
    await outline.locator('summary').tap()
    await button(reader, '展开代码').tap()
    await button(reader, 'Q1 批注').tap()
    await button(reader, '全屏编辑').tap()
    await reader.getByRole('textbox', {name:'Q1 批注内容'}).fill('保留折叠状态')
    await button(reader, '完成').tap()
    await expect(button(reader, '汇总批注 (1)')).toBeVisible()
    await viewSession(page, 'omp', true)
    await button(page, '切换会话').tap()
    await side(page, 'pi').tap()
    await expect(outline).toHaveJSProperty('open', true)
    await expect(button(reader, '折叠代码')).toHaveAttribute('aria-expanded', 'true')
    await expect(reader.getByText('保留折叠状态')).toBeVisible()
    await expect(reader.getByRole('textbox', {name:'回复'})).not.toBeFocused()
    await expect(button(reader, '汇总批注 (1)')).toBeVisible()
    expect(inputs()).toEqual([])
  })

  if (touch) test('landscape keyboard keeps the transcript, reply and send button visible', async ({page}, info) => {
    const pi = await join('pi', entry('a', null, '背景说明。\n\n'.repeat(20) + 'Q1：是否继续？\n\nQ2：需要复核吗？'))
    await report(pi, 'awaiting-input', 1)
    await page.setViewportSize({width: 844, height: 390})
    await open(page, true)
    const body = viewer(page).getByRole('region', {name: '对话正文'})
    const reply = viewer(page).getByRole('textbox', {name: '回复'})
    const send = button(viewer(page), '发送')
    // As on iOS, the layout viewport stays put when the keyboard pans the visual viewport.
    const keyboard = (open: boolean) => page.evaluate(open => {
      const viewport = window.visualViewport!
      if (open) {
        Object.defineProperties(viewport, { height: {value: 160, configurable: true}, offsetTop: {value: 48, configurable: true} })
      } else {
        Reflect.deleteProperty(viewport, 'height')
        Reflect.deleteProperty(viewport, 'offsetTop')
      }
      viewport.dispatchEvent(new Event('resize'))
    }, open)
    const draft = '保留草稿\n'.repeat(12)
    await expect(body).toContainText('是否继续？')
    await expectBottom(body)
    await reply.tap()
    await keyboard(true)
    await reply.fill(draft)
    await expect(send).toBeEnabled()
    await expect(reply).toBeFocused()
    const fits = (element: Locator, minimum: number) => expect.poll(() => element.evaluate((el, min) => {
      const {top, bottom, height} = el.getBoundingClientRect()
      const viewport = window.visualViewport!
      return height >= min && top >= viewport.offsetTop && bottom <= viewport.offsetTop + viewport.height
    }, minimum)).toBe(true)
    await report(pi, 'working', 2)
    const working = workingIndicator(page)
    await expectWorkingLeft(page, reply)
    await fits(working, 1)
    await fits(body, 60)
    await fits(reply, 44)
    await fits(send, 44)
    await expectBottom(body)
    await page.screenshot({path: info.outputPath('landscape-keyboard.png')})
    await keyboard(false)
    await expect(button(page, '切换会话')).toBeInViewport({ratio: 1})
    await expect(reply).toHaveValue(draft)
    await button(body, 'Q1 批注').tap()
    await keyboard(true)
    const editor = viewer(page).getByRole('textbox', {name: 'Q1 批注内容'})
    await expect(editor).toBeFocused()
    await fits(editor, 40)
    await expectWorkingLeft(page, editor)
    await fits(working, 1)
    await expect(editor).toBeInViewport({ratio: 1})
    await keyboard(false)
    await page.setViewportSize({width: 390, height: 844})
    await expect(editor).toHaveValue('是')
    await expectWorkingLeft(page, editor)
    await button(page, '下一题').tap()
    await expectWorkingLeft(page, viewer(page).getByRole('textbox', {name: 'Q2 批注内容'}))
    await page.screenshot({path: info.outputPath('annotation-working.png')})
    await button(page, '退出').tap()
    await expect(reply).toHaveValue(draft)
    await expect(send).toHaveCount(0)
    await expect(button(page, '汇总批注 (2)')).toBeInViewport({ratio: 1})
    await retireAgent(host, pi)
    await expect(working).toBeHidden()
  })

  test('reply grows and shrinks, then collects offline annotations in answer order and takes focus', async ({page}) => {
    const pi = await join('pi', entry('q', null, '请检查发布计划', 'user') +
      entry('a', 'q', '❓ **Q1 - 安装**：先验证安装流程。\n\n' + '安装说明。\n\n'.repeat(32) + '### Q2 - 验证') +
      entry('b', 'a', 'Q3：再核对回滚步骤。'))
    await open(page, touch)
    const body = viewer(page).getByRole('region', { name: '对话正文' })
    const first = body.locator('[data-message-id=a]')
    const second = body.locator('[data-message-id=b]')
    await expect(second).toContainText('再核对回滚步骤。')
    await retireAgent(host, pi)
    if (touch) {
      await expect(page.locator('.mobile-header').getByText('离线', {exact: true})).toBeVisible()
      await expect(viewer(page).getByRole('textbox', {name: '回复'})).toBeHidden()
      await button(page, '更多操作').tap()
      await button(page, '编辑草稿').tap()
    } else await expect(viewer(page)).toContainText('会话已离线，仍可编辑草稿。')
    const draft = page.getByRole('textbox', {name: '回复'})
    const height = async () => (await draft.boundingBox())!.height
    const initial = await height()
    await draft.fill('第一行\n第二行')
    if (touch) await expect.poll(height).toBeGreaterThan(initial)
    else await expect.poll(height).toBe(initial)
    await draft.press('Enter')
    await expect.poll(height).toBeGreaterThan(initial)
    await draft.fill('长篇意见\n'.repeat(60))
    const viewport = page.viewportSize()!
    const expectCapped = async () => {
      if (touch) {
        await expect.poll(() => draft.evaluate(el => {
          const css = getComputedStyle(el)
          return (el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight)
        })).toBeCloseTo(4, 1)
      } else await expect.poll(async () => Math.abs(await height() - page.viewportSize()!.height * 0.4)).toBeLessThan(2)
      await expect(draft).toBeInViewport({ratio: 1})
      await expect(button(page, '发送')).toBeInViewport()
    }
    await expectCapped()
    // Chrome scrolls the caret into view, not necessarily the textarea's padding.
    const line = await draft.evaluate(el => parseFloat(getComputedStyle(el).lineHeight))
    await draft.press('Control+Home')
    await expect.poll(() => draft.evaluate(el => el.scrollTop)).toBeLessThan(line)
    await draft.press('Control+End')
    await expect.poll(() => draft.evaluate(el => el.scrollTop)).toBeGreaterThan(line)
    await expect.poll(() => draft.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(line)
    if (touch) {
      await page.setViewportSize({width: viewport.width, height: 600})
      await expectCapped()
      await page.setViewportSize(viewport)
      await expectCapped()
    }
    await draft.fill('已有草稿')
    await expect.poll(height).toBe(initial)
    await expect(button(page, '发送')).toBeDisabled()
    await expect(viewer(page).getByRole('button', {name: /汇总批注/})).toHaveCount(0)
    await expect(body.getByRole('article', {name: '用户'}).getByRole('button', {name: /批注/})).toHaveCount(0)
    const editor = viewer(page).getByRole('textbox', {name: /批注内容$/})
    await activate(button(second, 'Q3 批注'), touch)
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('是')
    await page.keyboard.insertText('说明回滚')
    await activate(button(first, 'Q2 批注'), touch)
    await expect(editor).toHaveAccessibleName('Q2 批注内容')
    await expect(second.getByText('说明回滚')).toBeVisible()
    await activate(button(second, 'Q3 已批注'), touch)
    await expect(editor).toHaveValue('说明回滚')
    await page.keyboard.insertText('补充回滚条件')
    await editor.press('Escape')
    await activate(button(first, 'Q1 批注'), touch)
    await page.keyboard.insertText('安装前检查')
    await editor.press('Enter')
    await page.keyboard.insertText('安装后验证')
    await expect(editor).toHaveValue('安装前检查\n安装后验证')
    if (touch) await button(viewer(page), '下一题').tap()
    else await editor.press('Tab')
    await expect(editor).toHaveAccessibleName('Q2 批注内容')
    await expect(editor).toBeInViewport({ratio: 1})
    await expect(editor).toBeFocused()
    expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    if (touch) await button(viewer(page), '完成').tap()
    else await editor.press('Tab')
    const collect = button(page, '汇总批注 (3)')
    await expect(collect).toBeFocused()
    if (touch) await activate(collect, touch)
    else await page.keyboard.press('Enter')
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('已有草稿\nQ1 安装前检查\n安装后验证\nQ2 是\nQ3 补充回滚条件\n')
    await expect.poll(height).toBeGreaterThan(initial)
    await expect(viewer(page).getByRole('button', {name: /汇总批注/})).toHaveCount(0)
    await expect(body.getByRole('button', { name: /^Q\d+ 批注$/ })).toHaveCount(3)
    await expect(body).not.toContainText('补充回滚条件')
    await expect(button(page, '发送')).toBeDisabled()
    expect(inputs()).toEqual([])
  })

  test('continuous answers stay put when visible and dock at the reply bar only when clipped', async ({page}) => {
    const text = ['背景说明。\n\n'.repeat(18), 'Q1：保留设置？', '建议保留。', '---', 'Q2：启用验证？', '建议启用。', '---',
      'Q3：如何发布？', '发布步骤。\n\n'.repeat(30), '建议先做灰度发布。', '---', 'Q4：记录结果？', '建议记录。'].join('\n\n')
    await join('pi', entry('a', null, text) + entry('b', 'a', '后续消息。\n\n'.repeat(20)))
    await open(page, touch)
    const body = viewer(page).getByRole('region', {name: '对话正文'})
    const editor = viewer(page).getByRole('textbox', {name: /批注内容$/})
    const position = () => body.evaluate(el => el.scrollTop)
    const gap = async () => {
      const field = (await editor.boundingBox())!
      return (await viewer(page).locator('.session-reader-reply').boundingBox())!.y - field.y - field.height
    }
    const docked = async () => expect.poll(async () => Math.abs(await gap() - 12)).toBeLessThan(2)
    const first = button(body, 'Q1 批注')
    await first.scrollIntoViewIfNeeded()
    await body.evaluate((el, y) => { el.scrollTop += y - el.getBoundingClientRect().top - 16 }, (await first.boundingBox())!.y)
    if (touch) {
      await first.tap()
      await expect(editor).toBeFocused()
      await button(page, '下一题').tap()
      await expect(editor).toHaveAccessibleName('Q2 批注内容')
      await button(page, '下一题').tap()
      await expect(editor).toHaveAccessibleName('Q3 批注内容')
      await expect(editor).toBeFocused()
      await expect(button(body, 'Q3 已批注')).toBeInViewport({ratio:1})
      await expect(body.getByText('建议先做灰度发布。')).not.toBeInViewport()
      await body.evaluate(el => { el.scrollTop += 180 })
      const scrolled = await position()
      await page.keyboard.insertText('第一行\n第二行\n第三行')
      await expect.poll(position).toBe(scrolled)
      await button(page, '上一题').tap()
      await expect(editor).toHaveAccessibleName('Q2 批注内容')
      await button(page, '下一题').tap()
      await expect(editor).toHaveValue('第一行\n第二行\n第三行')
      await button(page, '下一题').tap()
      await button(page, '完成').tap()
      await expect(button(page, '汇总批注 (4)')).toBeFocused()
      await expect(viewer(page).getByRole('textbox', { name: '回复' })).toHaveValue('')
      return
    }
    const initial = await position()
    const now = new Date()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(new Date(now.getTime() + 1000))
    await activate(first, touch)
    await page.keyboard.press('Tab')
    await page.clock.runFor(300)
    await expect(editor).toHaveAccessibleName('Q2 批注内容')
    expect(await position()).toBe(initial)

    await activate(button(body, '下一题'), touch)
    await page.clock.runFor(64)
    const halfway = await position()
    expect(halfway).toBeGreaterThan(initial)
    await page.clock.runFor(240)
    expect(await position()).toBeGreaterThan(halfway)
    await docked()
    await expect(body.getByText('建议先做灰度发布。')).toBeInViewport({ratio: 1})
    await expect(button(body, 'Q3 已批注')).not.toBeInViewport()
    await page.keyboard.insertText('第一行\n第二行\n第三行')
    await docked()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('ArrowUp')
    await expect(editor).toHaveAccessibleName('Q3 批注内容')
    // Activate without scrolling the title into view before testing the editor's own positioning.
    await button(body, 'Q2 已批注').dispatchEvent('click')
    await page.clock.runFor(300)
    await expect(editor).toHaveAccessibleName('Q2 批注内容')
    await docked()

    await page.keyboard.press('Tab')
    await page.clock.runFor(64)
    await body.dispatchEvent('wheel', {deltaY: -100})
    const interrupted = await position()
    await page.clock.runFor(300)
    expect(await position()).toBe(interrupted)
    await button(body, 'Q2 已批注').dispatchEvent('click')
    await page.clock.runFor(48)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.clock.runFor(300)
    await expect(editor).toHaveAccessibleName('Q4 批注内容')
    await docked()
    // Q3's recommendation and answer are visible above Q4, but its title is not.
    await expect(body.getByText('建议先做灰度发布。')).toBeInViewport({ratio: 1})
    await expect(button(body, 'Q3 已批注')).not.toBeInViewport()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await button(body, 'Q3 已批注').dispatchEvent('click')
    await expect(editor).toHaveAccessibleName('Q3 批注内容')
    await docked()
    await page.keyboard.press('Tab')
    await docked()
    const final = await position()
    await page.keyboard.press('Tab')
    await page.clock.runFor(300)
    await expect(button(page, '汇总批注 (4)')).toBeFocused()
    expect(await position()).toBe(final)
  })

  test('jump loads the latest user turn, aligns its first answer and follows short or pending turns', async ({page}) => {
    const answers = Array.from({length: 41}, (_, i) => entry('a' + i, i ? 'a' + (i - 1) : 'latest', '答复段落 ' + i)).join('')
    await join('pi', entry('old', null, '上一轮', 'user') + entry('prior', 'old', '之前的回答') +
      entry('latest', 'prior', '请逐项说明', 'user') + answers)
    await open(page, touch)
    const scroll = viewer(page).getByRole('region', {name: '对话正文'})
    const jump = button(page, '最近用户回复')
    const first = scroll.locator('[data-message-id=a0]')
    await expect(scroll.locator('[data-message-id=a40]')).toBeInViewport()
    await expect(first).toHaveCount(0)
    for (let attempt = 0; attempt < 2; attempt++) {
      await activate(jump, touch)
      await expect(first).toBeInViewport()
      await expect.poll(async () => Math.abs((await first.boundingBox())!.y - (await scroll.boundingBox())!.y)).toBeLessThan(3)
    }
    const pending = scroll.locator('[data-message-id=next]')
    const short = scroll.locator('[data-message-id=short]')
    fs.appendFileSync(file('pi-shared'), entry('next', 'a40', '请给一句总结', 'user'))
    await refresh(page)
    await expect(pending).toBeAttached()
    await expect(pending).not.toBeInViewport()
    await activate(jump, touch)
    await expectBottom(scroll)
    await expect(pending).toBeInViewport()
    fs.appendFileSync(file('pi-shared'), entry('short', 'next', '检查完成。'))
    await refresh(page)
    await expect(short).toBeInViewport()
    await expectBottom(scroll)
    await scroll.press('Home')
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0)
    await expect(short).not.toBeInViewport()
    await activate(jump, touch)
    await expectBottom(scroll)
    await expect(pending).toBeInViewport()
    await expect(short).toBeInViewport()
    fs.appendFileSync(file('pi-shared'), entry('more', 'short', '补充说明。'))
    await refresh(page)
    await expect(scroll.locator('[data-message-id=more]')).toBeInViewport()
    await expectBottom(scroll)
  })

  test('local pictures zoom, save and reload the current file without running SVG content', async ({page}, info) => {
    const picture = path.join(host.cwd, 'diagram.svg')
    const svg = (width: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="136">
      <script>window.top.document.title='unsafe'</script>
      <rect width="100%" height="100%" fill="#284b63"/><circle cx="64" cy="68" r="36" fill="#96dcc8"/>
      <text x="120" y="80" font-size="26" fill="white">会话截图</text></svg>`
    fs.writeFileSync(picture, svg(320))
    await join('pi', entry('shot', null, '## 页面效果\n\n![示意图](diagram.svg)'))
    await open(page, touch)
    const inline = page.getByRole('img', { name: '示意图' })
    await expect(inline).toHaveJSProperty('naturalWidth', 320)
    await expect(inline).toHaveAttribute('loading', 'lazy')
    await expect(page).not.toHaveTitle('unsafe')
    await activate(inline, touch)
    const viewer = page.getByRole('dialog', { name: '图片预览' })
    const large = viewer.getByRole('img')
    await expect(large).toHaveJSProperty('naturalWidth', 320)
    const before = (await large.boundingBox())!
    await activate(viewer.getByRole('button', { name: '放大' }), touch)
    await expect.poll(async () => (await large.boundingBox())!.width).toBeGreaterThan(before.width)
    if (!touch) {
      const zoomed = (await large.boundingBox())!
      await large.hover()
      await page.mouse.down()
      await page.mouse.move(zoomed.x + zoomed.width / 2 + 45, zoomed.y + zoomed.height / 2)
      await page.mouse.up()
      await expect.poll(async () => (await large.boundingBox())!.x).toBeGreaterThan(zoomed.x + 30)
    }
    await page.screenshot({ path: info.outputPath(touch ? 'mobile-viewer.png' : 'desktop-viewer.png') })
    const download = page.waitForEvent('download')
    await activate(viewer.getByText('保存原图'), touch)
    expect(fs.readFileSync(await (await download).path(), 'utf8')).toBe(svg(320))
    if (touch) await viewer.getByRole('button', { name: '关闭' }).tap()
    else await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()
    fs.writeFileSync(picture, svg(240))
    await refresh(page)
    await expect(inline).toHaveJSProperty('naturalWidth', 240)
    fs.unlinkSync(picture)
    await refresh(page)
    await expect(page.getByText(/图片加载失败/)).toBeVisible()
    fs.writeFileSync(picture, svg(280))
    await activate(button(page, '重新加载'), touch)
    await expect(inline).toHaveJSProperty('naturalWidth', 280)
  })

  test('read long answers, switch same-id sessions and submit a multiline reply by shortcut or button', async ({page}, info) => {
    const intro = Array.from({length: 85}, (_, i) => entry(`m${i}`, i ? `m${i-1}` : null, `第 ${i} 条 · 核对本次发布的原生会话记录。`, i % 2 ? 'assistant' : 'user')).join('')
    const sample = `## 发布检查\n\n| 环境 | 检查项 | 说明 | 结果 |\n|---|---|---|---|\n| Windows | NativeSessionReader | 保存原始问答并核对所选分支 | 通过 |\n\n\`\`\`html\n<div style="background:#e7eadb;color:#233823;padding:16px;border-left:4px solid #73974f">已保存完整分支 · 允许继续阅读</div>\n\`\`\`\n\n\`\`\`svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 60"><path d="M20 30H340" stroke="#647260"/><circle cx="20" cy="30" r="9" fill="#457952"/><circle cx="340" cy="30" r="9" fill="#457952"/><text x="130" y="20">分支核验完成</text></svg>\n\`\`\``
    const pi = await join('pi', intro + entry('summary', 'm84', sample))
    const omp = await join('omp', entry('other', null, '另一条原生回答'))
    await report(pi, 'awaiting-input', 1)
    await report(omp, 'working', 2)
    const start = await open(page, touch)
    const scroll = page.locator('.session-reader-messages')
    const draft = page.getByRole('textbox', {name: '回复'})
    const heading = touch ? page.locator('.mobile-header') : viewer(page).locator('.session-reader-heading')
    if (!touch) await expect(heading).toContainText('已接入')
    await expect(heading).toContainText('等待用户输入')
    await expect(scroll.locator('article')).toHaveCount(40)
    await expect(scroll.locator('article').first()).toContainText('第 46 条')
    await expect(scroll.getByRole('heading', {name:'发布检查'})).toBeVisible()
    await expect(scroll.getByTitle('SVG 预览')).toBeVisible()
    await expect(scroll.getByTitle('HTML 预览')).toHaveCount(0)
    await expectBottom(scroll)
    await activate(scroll.getByRole('button', { name: '预览', exact: true }), touch)
    await expect(scroll.getByTitle('HTML 预览').contentFrame().getByText('已保存完整分支 · 允许继续阅读')).toBeVisible()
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
    await draft.dispatchEvent('keydown', {key: 'Enter', ctrlKey: true, isComposing: true})
    const original = '第一行\n第二行'
    await expect(draft).toHaveValue(original)
    expect(inputs()).toEqual([])
    const switchTo = async (harness: string) => {
      if (touch) await button(page, '切换会话').tap()
      await activate(side(page, harness), touch)
      await expect(page.locator('.session-reader')).toHaveAttribute('data-harness', harness)
      if (touch) await expect(side(page, harness)).toBeHidden()
      expect(page.url()).toBe(start)
    }
    await viewSession(page, 'omp', touch)
    if (!touch) await expect(heading).toContainText('已接入')
    await expect(heading).toContainText('工作中')
    await expect(scroll).toContainText('另一条原生回答')
    await expect(draft).toHaveValue('')
    if (touch) await expect(heading.getByText('工作中', {exact:true})).toBeInViewport()
    else await expect(button(page, '最近用户回复')).toBeDisabled()
    const working = workingIndicator(page)
    if (touch) await expectWorkingLeft(page, draft)
    else {
      await expect(working).toBeInViewport({ratio: 1})
      const dots = (await working.boundingBox())!
      const input = (await draft.boundingBox())!
      expect(dots.y + dots.height).toBeLessThanOrEqual(input.y)
      expect(Math.abs(dots.x - input.x)).toBeLessThan(30)
    }
    await draft.fill('另一条草稿')
    await expect(button(page, '发送')).toBeDisabled()
    await draft.press('Control+Enter')
    await report(omp, 'awaiting-input', 2)
    await expect(working).toBeHidden()
    if (touch) await expect(heading.getByText('工作中', {exact:true})).toBeHidden()
    await expect(button(page, '发送')).toBeEnabled()
    await expect(draft).toHaveValue('另一条草稿')
    expect(inputs()).toEqual([])
    await switchTo('pi')
    await expect(draft).toHaveValue(original)
    await expect(button(page, '发送')).toBeEnabled()
    if (touch) await page.screenshot({path: info.outputPath('reader-mobile.png')})
    if (touch) await button(page, '发送').tap()
    else await draft.press('Control+Enter')
    await expect(draft).toHaveValue('')
    expect(inputs()).toMatchObject([{harness: 'pi', sessionId: 'shared', input: original}])
    await expect(scroll).not.toContainText('第一行')
    fs.appendFileSync(file('pi-shared'), entry('echo', 'summary', original, 'user'))
    await refresh(page)
    await expect(scroll.locator('[data-message-id=echo]')).toBeInViewport()
    await switchTo('omp')
    await expect(draft).toHaveValue('另一条草稿')
    await clickMainTab(page, 'agent', touch)
    await expect(liveView(page, 'pi')).toHaveAttribute('aria-pressed', 'true')
    await expect(liveView(page, 'omp')).toHaveAttribute('aria-pressed', 'true')
    await clickMainTab(page, 'viewer', touch)
    await expect(scroll).toContainText('另一条原生回答')
    await expect(draft).toHaveValue('另一条草稿')
    await page.reload()
    await expect(scroll).toContainText('另一条原生回答')
    await expect(draft).toHaveValue('另一条草稿')
    await clickMainTab(page, 'agent', touch)
    await expect(liveView(page, 'pi')).toHaveAttribute('aria-pressed', 'true')
    await expect(liveView(page, 'omp')).toHaveAttribute('aria-pressed', 'true')
    await activate(liveView(page, 'omp'), touch)
    if (touch) await button(page, '切换会话').tap()
    await activate(viewer(page).getByRole('button', { name: /^移出 omp/ }), touch)
    const removal = page.getByRole('dialog', { name: '确认解除 view？' })
    await expect(removal).toContainText('omp · shared')
    await expect(button(removal, '解除并关闭 Agent 会话')).toBeDisabled()
    await expect(removal).toContainText('不支持关闭')
    await activate(button(removal, '仅解除'), touch)
    await expect(scroll).toContainText('发布检查')
    await expect(draft).toHaveValue('')
    await clickMainTab(page, 'agent', touch)
    await expect(liveView(page, 'omp')).toHaveAttribute('aria-pressed', 'false')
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
  fs.appendFileSync(file('pi-shared'), entry('extra', 'm81', '追加回答'))
  await report(pi, 'working', 1)
  await expect(scroll).toContainText('追加回答')
  await expect.poll(async () => Math.abs(await y() - top)).toBeLessThan(3)
  await expect(side(page, 'omp')).toHaveCount(0)
  expect(reads).not.toContain('omp')
  await clickMainTab(page, 'agent')
  await clickMainTab(page, 'viewer')
  await expect(anchor).toBeInViewport()
  await expect.poll(async () => Math.abs(await y() - top)).toBeLessThan(3)
  await viewSession(page, 'omp')
  await expect(side(page, 'omp')).toContainText('工作中')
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

test('removing the last shared session returns desktop and mobile readers to Agent but leaves Task open', async ({page, context}) => {
  const pi = await join('pi', entry('first', null, '共享的最后一条会话'))
  const task = await context.newPage()
  await openApp(task, host.baseURL)
  const taskPanel = task.getByRole('tabpanel', {name: 'task', exact: true})
  const taskViewerTab = task.getByRole('tab', {name: 'viewer', exact: true})
  await expect(taskPanel).toBeVisible()
  await open(page)
  await expect(taskViewerTab).toBeVisible()
  await expect(taskPanel).toBeVisible()
  const mobile = await context.newPage()
  await mobile.setViewportSize({width: 390, height: 844})
  await openApp(mobile, host.baseURL)
  await expect(viewer(mobile)).toContainText('共享的最后一条会话')
  await retireAgent(host, pi)
  await expect(viewer(page).locator('.session-reader-heading')).toContainText('未接入')
  await expect(mobile.locator('.mobile-header')).toContainText('离线')
  await viewer(page).getByRole('button', {name: /^移出 pi/}).click()
  await button(page.getByRole('dialog', {name: '确认解除 view？'}), '仅解除').click()
  for (const reader of [page, mobile]) {
    await expect(reader.getByRole('tabpanel', {name: 'agent', exact: true})).toBeVisible()
    await expect(viewer(reader)).toBeHidden()
  }
  await button(mobile, '展开导航').click()
  await expect(mobile.getByRole('tab', {name: 'agent', selected: true})).toBeFocused()
  await expect(mobile.getByRole('tab', {name: 'viewer', exact: true})).toHaveCount(0)
  await expect(taskViewerTab).toHaveCount(0)
  await expect(taskPanel).toBeVisible()
})

test('server restart clears viewer state and offline edits without deleting native history', async ({page}) => {
  await join('pi', entry('q', null, '重启前', 'user'))
  await open(page)
  const scroll = page.locator('.session-reader-messages')
  await expect(scroll).toContainText('重启前')
  await host.stop()
  await expect(page.locator('.session-reader-heading')).toContainText('状态未知')
  await expect(viewer(page).getByText('状态连接已中断，仍可编辑草稿。')).toBeVisible()
  const draft = page.getByRole('textbox', {name: '回复'})
  await draft.fill('断线草稿')
  await expect(viewer(page)).toContainText('未同步')
  await expect(button(page, '发送')).toBeDisabled()
  fs.appendFileSync(file('pi-shared'), entry('offline', 'q', '观察中断期间保存'))
  await host.restart()
  await expect(page.getByRole('tabpanel', { name: 'agent', exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'viewer', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await button(page, 'view').click()
  await expect(scroll).toContainText('观察中断期间保存')
  await expect(page.locator('.session-reader-heading')).toContainText('未接入')
  await expect(draft).toBeEditable()
  await expect(draft).toHaveValue('')
  await expect(button(page, '发送')).toBeDisabled()
})

test('two devices share answers, collect across pages and discard late saves on removal', async ({page, browser}, info) => {
  const long = Array.from({length: 45}, (_, i) => entry('m' + i, i ? 'm' + (i - 1) : 'first', '旧消息 ' + i)).join('')
  const pi = await join('pi', entry('first', null, 'Q1：早期问题') + long + entry('last', 'm44', 'Q9：末尾问题\n\n建议先看说明。\n\n---\n\nQ3：需要验证吗？'))
  await join('omp', entry('only', null, '另一会话'))
  await open(page)
  const other = await browser.newPage()
  const reply = (p: Page) => viewer(p).getByRole('textbox', {name: '回复'})
  async function answer(p: Page, number: number, text: string) {
    await button(p, 'Q' + number + ' 批注').click()
    const field = viewer(p).getByRole('textbox', { name: /批注内容$/ })
    await field.fill(text)
    await field.press('Escape')
  }
  try {
    await openApp(other, host.baseURL)
    await expect(viewer(other)).toContainText('末尾问题')
    await button(page, '加载更早消息').click()
    await answer(page, 1, '跨页答案')
    await answer(page, 3, '第三题')
    await expect(viewer(other).getByText('第三题', {exact:true})).toBeVisible()
    await answer(other, 9, '第九题')
    await expect(button(other, '汇总批注 (3)')).toBeVisible()
    await expect(viewer(other)).not.toContainText('早期问题')
    await expect(viewer(page).getByText('第九题', {exact:true})).toBeVisible()
    await other.reload()
    const last = viewer(other).locator('[data-message-id=last]')
    await expect(last.locator('.reader-question-answer')).toHaveText(['Q9 第九题', 'Q3 第三题'])
    await expect(last.locator('.reader-question-answer + hr')).toHaveCount(1)
    await reply(page).fill('共享草稿')
    await expect(reply(other)).toHaveValue('共享草稿')
    await viewSession(page, 'omp')
    await expect(side(other, 'omp')).toBeVisible()
    await expect(side(other, 'pi')).toHaveAttribute('aria-current', 'page')
    await retireAgent(host, pi)
    await expect(viewer(other).locator('.session-reader-heading')).toContainText('未接入')
    await expect(button(other, '汇总批注 (3)')).toBeVisible()
    await button(other, '回到底部').click()
    await expectBottom(viewer(other).locator('.session-reader-messages'))
    await other.screenshot({path:info.outputPath('shared-viewer.png')})
    await button(other, '汇总批注 (3)').click()
    const combined = '共享草稿\nQ1 跨页答案\nQ9 第九题\nQ3 第三题\n'
    await expect(reply(other)).toHaveValue(combined)
    await side(page, 'pi').click()
    await expect(reply(page)).toHaveValue(combined)
    await expect(viewer(page).getByRole('button', {name: /汇总批注/})).toHaveCount(0)
    const held = Promise.withResolvers<void>()
    const delayed = Promise.withResolvers<void>()
    await other.route('**/api/sessions/viewer', async route => {
      if (route.request().postDataJSON().action === 'draft') {
        held.resolve()
        await delayed.promise
      }
      await route.continue()
    })
    await reply(other).fill('迟到的编辑')
    await held.promise
    await viewer(page).getByRole('button', {name: /^移出 pi/}).click()
    const removal = page.getByRole('dialog', { name: '确认解除 view？' })
    await expect(removal).toContainText('清空该会话的批注及回复草稿')
    await button(removal, '仅解除').click()
    await expect(viewer(other)).toContainText('另一会话')
    await clickMainTab(page, 'agent')
    await page.getByRole('tab', { name: 'Agent 历史' }).click()
    await page.getByRole('listitem').filter({hasText:'pi · shared'}).getByRole('button', {name:'view', exact:true}).click()
    await expect(reply(page)).toHaveValue('')
    await side(other, 'pi').click()
    const stale = other.waitForResponse(r => r.url().endsWith('/api/sessions/viewer') && r.request().postDataJSON().action === 'draft')
    delayed.resolve()
    expect((await stale).status()).toBe(409)
    await expect(reply(other)).toHaveValue('')
    await expect(reply(page)).toHaveValue('')
  } finally { await other.close() }
})

test('two devices replay disconnected edits, prompt on conflicting drafts and warn before leaving', async ({page, browser}) => {
  await join('pi', entry('question', null, 'Q1：保留修改吗？'))
  await open(page)
  const device = await browser.newContext()
  const peer = await device.newPage()
  const streams = new Set<() => void>()
  let resume: PromiseWithResolvers<void> | undefined
  const relay = await startLoopbackHttpServer(async (request, response) => {
    const controller = new AbortController()
    const disconnect = () => response.destroy()
    response.once('close', () => { controller.abort(); streams.delete(disconnect) })
    try {
      if (resume && request.url === '/api/sessions/viewer') {
        response.destroy()
        return
      }
      if (request.url === '/api/sessions/events') {
        await resume?.promise
        if (controller.signal.aborted) return
        streams.add(disconnect)
      }
      const buffers: Buffer[] = []
      for await (const part of request) buffers.push(part)
      const upstream = await fetch(host.baseURL + request.url, {
        method: request.method, signal: controller.signal,
        headers: {
          'content-type': request.headers['content-type'] ?? 'application/octet-stream',
          ...(request.headers.authorization && { authorization: request.headers.authorization }),
        },
        body: buffers.length ? Buffer.concat(buffers) : undefined,
      })
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream' })
      if (upstream.body) for await (const data of upstream.body) response.write(data)
      response.end()
    } catch (error) {
      if (!controller.signal.aborted) response.destroy(error instanceof Error ? error : undefined)
    }
  })
  const draft = viewer(page).getByRole('textbox', {name:'回复'})
  const local = viewer(peer).getByRole('textbox', {name:'回复'})
  const loseConnection = async () => {
    resume = Promise.withResolvers<void>()
    for (const disconnect of streams) disconnect()
    await expect(viewer(peer)).toContainText('状态未知')
    return () => {
      resume?.resolve()
      resume = undefined
    }
  }
  try {
    await signInRelay(host.baseURL, relay.baseURL)
    await openApp(peer, relay.baseURL)
    await expect(viewer(peer)).toContainText('保留修改吗')
    const reconnect = await loseConnection()
    await local.click()
    await local.fill('断线期间填写')
    await expect(viewer(peer)).toContainText('未同步')
    const [warning] = await Promise.all([peer.waitForEvent('dialog'), peer.close({runBeforeUnload:true})])
    expect(warning.type()).toBe('beforeunload')
    await warning.dismiss()
    reconnect()
    await expect(draft).toHaveValue('断线期间填写')
    const reconcile = await loseConnection()
    await local.fill('使用本机')
    const saved = page.waitForResponse(r => r.url().endsWith('/api/sessions/viewer') && r.request().postDataJSON().action === 'draft')
    await draft.fill('其他设备已修改')
    expect((await saved).ok()).toBe(true)
    const choice = peer.waitForEvent('dialog')
    reconcile()
    const conflict = await choice
    expect(conflict.type()).toBe('confirm')
    await conflict.dismiss()
    await expect(local).toHaveValue('其他设备已修改')
    await expect(viewer(peer)).not.toContainText('未同步')
  } finally {
    resume?.resolve()
    await device.close()
    await relay.close()
  }
})

test('a send overtaken by another device’s annotation leaves the draft and answer intact', async ({page, context}) => {
  await join('pi', entry('q', null, 'Q1：是否发布？'))
  await open(page)
  const peer = await context.newPage()
  await openApp(peer, host.baseURL)
  const draft = viewer(page).getByRole('textbox', {name: '回复'})
  await draft.fill('准备发布')
  await expect(button(peer, '发送')).toBeEnabled()
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/api/sessions/viewer', async route => {
    if (route.request().postDataJSON().action === 'send') {
      held.resolve()
      await release.promise
    }
    await route.continue()
  })
  const response = page.waitForResponse(r => r.url().endsWith('/api/sessions/viewer') && r.request().postDataJSON().action === 'send')
  await draft.press('Control+Enter')
  await held.promise
  try {
    await button(peer, 'Q1 批注').click()
    await peer.getByRole('textbox', {name:'Q1 批注内容'}).fill('先检查')
    await button(peer, '完成').click()
    await expect(viewer(page).getByText('先检查', {exact: true})).toBeVisible()
  } finally { release.resolve() }
  expect((await response).status()).toBe(409)
  await expect(draft).toHaveValue('准备发布')
  await expect(button(page, '发送')).toHaveCount(0)
  await button(page, '汇总批注 (1)').click()
  await expect(draft).toHaveValue('准备发布\nQ1 先检查\n')
  expect(inputs()).toEqual([])
})

test('a delayed submission cannot change another draft, erase newer text, or duplicate a saved reply', async ({page, context}) => {
  const gate = file('release')
  host.setHerdrBehavior({prompt_gate: {wait_for_file: gate, timeout_ms: 12000}})
  await join('pi', entry('q', null, '原对话'))
  await join('omp', entry('o', null, '另一会话'))
  await open(page)
  const draft = page.getByRole('textbox', {name: '回复'})
  const peer = await context.newPage()
  await openApp(peer, host.baseURL)
  await draft.fill('等回执')
  await expect(button(peer, '发送')).toBeEnabled()
  await button(page, '发送').click()
  await expect.poll(() => inputs().map(call => call.input)).toEqual(['等回执'])
  await expect(button(peer, '发送')).toBeDisabled()
  await expect(viewer(peer)).toContainText('正在提交')
  await peer.close()
  await draft.fill('已经修改')
  fs.appendFileSync(file('pi-shared'), entry('u', 'q', '等回执', 'user'))
  await button(page, '刷新').click()
  await expect(page.locator('article[data-message-id=u]')).toContainText('等回执')
  await viewSession(page, 'omp')
  await draft.fill('乙的消息')
  const complete = page.waitForResponse(r => new URL(r.url()).pathname === '/api/sessions/viewer' && r.request().postDataJSON().action === 'send')
  fs.writeFileSync(gate, '')
  expect((await complete).ok()).toBe(true)
  await expect(draft).toHaveValue('乙的消息')
  await side(page, 'pi').click()
  await expect(draft).toHaveValue('已经修改')
  await expect(page.locator('.session-reader-messages article')).toHaveCount(2)
  const independent = await context.newPage()
  try {
    await open(independent)
    await expect(independent.getByRole('textbox', {name: '回复'})).toHaveValue('已经修改')
    await expect(independent.locator('article[data-message-id=u]')).toContainText('等回执')
  } finally { await independent.close() }
  await expect(draft).toHaveValue('已经修改')
  expect(inputs()).toHaveLength(1)
})

test('local raster pictures decode in the browser, including animated PNG and icons', async ({page}) => {
  // Independent 3×2 Pillow images, also used to check the bytes at the HTTP boundary.
  const samples: Record<string, string> = JSON.parse(fs.readFileSync(
    new URL('../../../backend/tests/sessions/conversation-pictures.json', import.meta.url), 'utf8'))
  const formats = ['png', 'apng', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico']
  for (const format of formats) fs.writeFileSync(path.join(host.cwd, `shot.${format}`), Buffer.from(samples[format], 'base64'))
  await join('pi', entry('images', null, formats.map(format => `![${format}](shot.${format})`).join('\n\n')))
  await open(page)
  await expect(viewer(page).locator('.reader-gallery img')).toHaveCount(formats.length)
  for (const format of formats) {
    const picture = page.getByRole('img', { name: format, exact: true })
    await expect(picture).toHaveJSProperty('naturalWidth', 3)
    await expect(picture).toHaveJSProperty('naturalHeight', 2)
  }
  await page.getByRole('img', { name: 'png', exact: true }).click()
  const gallery = page.getByRole('dialog', { name: '图片预览' })
  await button(gallery, '上一张').click()
  await expect(gallery.getByRole('img', { name: 'ico' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(gallery.getByRole('img', { name: 'png', exact: true })).toBeVisible()
})

test('OMP history hides read images and shows only screenshots referenced by the reply', async ({page}) => {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const sessionFile = path.join(host.cwd, 'sessions', '--work--', 'screens.jsonl')
  const blob = path.join(host.cwd, 'blobs', hash)
  const shot = path.join(host.cwd, '.test-artifacts', '本地 图片.png')
  for (const file of [sessionFile, blob, shot]) fs.mkdirSync(path.dirname(file), { recursive: true })
  for (const file of [blob, shot]) fs.writeFileSync(file, bytes)
  const tool = JSON.stringify({ type: 'message', id: 'tool', parentId: null, message: {
    role: 'toolResult', toolName: 'read', content: [
      { type: 'text', text: '隐藏的工具输出' }, { type: 'image', mimeType: 'image/png', data: `blob:sha256:${hash}` },
    ],
  } })
  const example = '<img src="one.png"\n     alt="示例一">\n\n<img src="two.png"\n     alt="示例二">'
  const answer = ['```html\n' + example + '\n```', '<img src=".test-artifacts/本地 图片.png" alt="本地截图">',
    `![原图](${pathToFileURL(shot).href})`, `<img src="${shot}" alt="绝对路径">`].join('\n\n')
  fs.writeFileSync(sessionFile, header('screens') + tool + '\n' + entry('reply', 'tool', answer))
  const agent = await registerAgent(host, 'screens', { harness: 'omp', sessionFile, cwd: host.cwd, sessionName: '截图记录' })
  await retireAgent(host, agent)
  await openApp(page, host.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const record = page.getByRole('listitem').filter({ has: page.getByText('截图记录', {exact: true}) })
  await record.getByRole('button', { name: 'view', exact: true }).click()
  const body = viewer(page).getByRole('region', { name: '对话正文' })
  await expect(body.getByRole('article', {name: '助手'}).locator('pre')).toHaveText(example)
  await expect(body.getByTitle('HTML 预览')).toHaveCount(0)
  await expect(body.getByRole('article', {name: '工具'})).toHaveCount(0)
  await expect(body).not.toContainText('隐藏的工具输出')
  const images = body.getByRole('img')
  await expect(images).toHaveCount(3)
  for (const image of await images.all()) await expect(image).toHaveJSProperty('naturalWidth', 1)
})

test('saved images stay between formatted input blocks and an image-only answer remains visible', async ({page}) => {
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
  const pictureInText = input.getByRole('img')
  await expect(input.locator('p')).toHaveText(['看图𠮷', '原文'])
  await expect(input.locator('p strong')).toHaveText('原文')
  expect(await pictureInText.evaluate(image => {
    const [before, after] = image.closest('article')!.querySelectorAll('p')
    return !!(before.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      !!(image.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
})

test('user Markdown keeps graphics as source and assistant previews are isolated on the native page', async ({page}, info) => {
  await withPreviewSample(page, async (text, verify) => {
    await join('pi', entry('user', null, text, 'user') + entry('answer', 'user', text))
    await open(page)
    const user = page.locator('article[data-message-id=user]')
    await expect(user.getByRole('heading', {name:'预览核对'})).toBeVisible()
    await expect(user.locator('iframe, img')).toHaveCount(0)
    await expect(user.locator('pre').filter({ hasText: 'flowchart LR' })).toBeVisible()
    await expect(user.locator('pre').filter({ hasText: '<svg' })).toHaveCount(2)
    await button(user, '原文').click()
    await expect(user.locator('pre')).toHaveText(text)
    await button(user, '渲染').click()
    const answer = page.locator('article[data-message-id=answer]')
    await verify(answer)
    await button(answer, '放大 Mermaid').click()
    const diagram = page.getByRole('dialog', { name: 'Mermaid 放大预览' })
    await button(diagram, '放大').click()
    await expect(diagram.getByText('125%')).toBeVisible()
    await button(diagram, '重置').click()
    await page.keyboard.press('Escape')
    await button(answer, 'Mermaid 源码').click()
    await expect(answer.locator('pre').filter({hasText:'flowchart LR'})).toBeVisible()
    await button(answer, 'Mermaid 预览').click()
    await answer.getByTitle('SVG 预览').last().screenshot({ path: info.outputPath('svg.png') })
    await answer.getByTitle('Mermaid 预览').screenshot({ path: info.outputPath('mermaid.png') })
  })
})
