import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import App from '../../src/app/App'
import { createSseSessionFeed } from '../../src/sessions/sseSessionFeed'
import { FakeSessionEventSource } from '../support/fakeSessionEventSource'
import { pictureResponse, stubObjectUrls } from '../support/media'
import { fakeViewer } from '../support/fakeViewer'
import { dockRegistry } from '../support/dockRegistry'
import { clickMainTab } from '../support/navigation'
import { emptyTaskCatalog } from '../support/taskCatalog'

const pi = { agentId: 'group', harness: 'pi', sessionId: 'same', displayName: '甲', cwd: 'D:/work', online: true, state: 'working', roundSequence: 2, deliverable: true }
const omp = { ...pi, harness: 'omp' as const, displayName: '乙', state: 'awaiting-input' }
const shutdown = { phase: 'none', serverTime: 1700000000000, monitoredAgentIds: [] }
const url = '/api/sessions/conversation'
const prompt = { id: 'question', role: 'user', text: '# 原文\n  继续', timestamp: '2026-01-03T00:00:00Z' }
const answer = { id: 'answer', role: 'assistant', text: '# 旧回答', timestamp: 1700000000000 }
const page = () => Response.json({ cwd: 'D:/work', messages: [prompt, answer], hasMore: false })

function liveView(name: string) {
  const agent = within(screen.getByRole('tabpanel', { name: 'agent' }))
  return within(agent.getByText(name).closest('article')!).getByRole('button', { name: 'view' })
}

function mountAgent(
  read: (query: URLSearchParams, signal: AbortSignal) => Response | Promise<Response>,
  { branch = () => [answer.id], ...options }: Parameters<typeof fakeViewer>[0] = {},
) {
  const source = new FakeSessionEventSource('/api/sessions/events')
  const viewer = fakeViewer({ branch, ...options })
  const reads: string[] = []
  const imageReads: URLSearchParams[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.startsWith('/api/conversation-images?')) {
      if (!init?.signal?.aborted) imageReads.push(new URL(input, location.origin).searchParams)
      return pictureResponse()
    }
    if (input === '/api/docks') return Response.json(dockRegistry())
    const response = emptyTaskCatalog(input, init) ?? viewer.fetch(input, init)
    if (response) return response
    if (input.startsWith(url + '?')) {
      reads.push(input)
      return read(new URLSearchParams(input.slice(url.length + 1)), init!.signal!)
    }
    throw new Error(`Unexpected request ${input}`)
  })
  render(<StrictMode><App sessionFeed={createSseSessionFeed({ eventSourceFactory: () => source })} /></StrictMode>)
  act(() => source.emit('snapshot', { sessions: [pi, omp], shutdown, viewer: viewer.snapshot }))
  clickMainTab(fireEvent, 'agent')
  return { source, reads, imageReads, sends: viewer.sends, snapshot: viewer.snapshot, removals: viewer.removals }
}

async function mount(
  read: Parameters<typeof mountAgent>[0],
  { initial = '甲', ...options }: Parameters<typeof fakeViewer>[0] & { initial?: string } = {},
) {
  const app = mountAgent(read, options)
  fireEvent.click(liveView(initial))
  await screen.findByRole('tabpanel', { name: 'viewer' })
  return app
}

async function pendingFirstView() {
  const pending = Promise.withResolvers<Response | void>()
  mountAgent(page, { open: () => pending.promise })
  await act(async () => { fireEvent.click(liveView('甲')) })
  expect(screen.getByRole('tabpanel', { name: 'agent' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  return pending
}

const removal = () => screen.getByRole('dialog', { name: '确认解除 view？' })
const choice = (name: string) => within(removal()).getByRole('button', { name })
const closeSession = () => choice('解除并关闭 Agent 会话')
const reader = () => within(screen.getByRole('tabpanel', { name: 'viewer' }))
const list = () => within(reader().getByRole('navigation', { name: '会话列表' }))
const selected = () => list().getByRole('button', { current: 'page' })
const button = (name: string | RegExp) => reader().getByRole('button', { name })
const draft = () => reader().getByRole('textbox', { name: '回复' })
const change = (value: string) => fireEvent.change(draft(), { target: { value } })
const working = () => reader().queryByRole('status', { name: '会话工作中' })
const note = () => reader().getByRole<HTMLTextAreaElement>('textbox', { name: /批注内容$/ })
const questions = { ...answer, text: '# 旧回答\n\nQ1：是否继续？' }
const notesPage = () => Response.json({ cwd: pi.cwd, messages: [prompt, questions], hasMore: false })

function annotate(value: string, trigger = button('Q1 批注')) {
  fireEvent.click(trigger)
  fireEvent.change(note(), { target: { value } })
  fireEvent.keyDown(note(), { key: 'Escape' })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps Agent visible and reports a failed first view without exposing an empty viewer', async () => {
  const pending = await pendingFirstView()
  await act(async () => { pending.resolve(new Response(null, { status: 503 })) })
  expect(screen.getByRole('alert')).toHaveTextContent(/无法将\s*甲\s*加入 viewer/)
  expect(liveView('甲')).toHaveAttribute('aria-pressed', 'false')
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
})

it('opens the requested session only after it joins the shared viewer', async () => {
  const pending = await pendingFirstView()
  await act(async () => { pending.resolve() })
  expect(screen.getByRole('tab', { name: 'viewer', selected: true })).toBeVisible()
  expect(selected()).toHaveTextContent('甲')
  expect(await reader().findByText('旧回答')).toBeVisible()
})

it('does not open viewer after navigating away and back to Agent during a pending view', async () => {
  const pending = await pendingFirstView()
  clickMainTab(fireEvent, 'task')
  expect(screen.getByRole('tabpanel', { name: 'task' })).toBeVisible()
  clickMainTab(fireEvent, 'agent')
  await act(async () => { pending.resolve() })
  expect(screen.getByRole('tab', { name: 'viewer', selected: false })).toBeVisible()
  expect(liveView('甲')).toHaveAttribute('aria-pressed', 'true')
})

it.each([['viewer', 'agent'], ['task', 'task']])('shows %s then %s when another client removes the last entry', async (current, destination) => {
  const { source, snapshot } = await mount(page)
  if (current === 'task') clickMainTab(fireEvent, 'task')
  expect(screen.getByRole('tab', { name: current, selected: true })).toBeVisible()
  await act(async () => source.emit('viewer', { ...snapshot, revision: snapshot.revision + 1, entries: [] }))
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  expect(screen.getByRole('tabpanel', { name: destination })).toBeVisible()
})

it('reorders only added sessions by activity but uses join order for the next selection after discarding a draft', async () => {
  const { source, snapshot, removals } = await mount(page)
  await reader().findByText('旧回答')
  change('甲的草稿')
  act(() => source.emit('upsert', { session: { ...pi, sessionId: 'third', displayName: '丙' } }))
  expect(list().getAllByRole('button', { name: /^移出 / })).toHaveLength(1)
  clickMainTab(fireEvent, 'agent')
  expect(liveView('甲')).toHaveAttribute('aria-pressed', 'true')
  expect(liveView('乙')).toHaveAttribute('aria-pressed', 'false')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  change('乙的草稿')
  clickMainTab(fireEvent, 'agent')
  await act(async () => { fireEvent.click(liveView('丙')) })
  expect(selected()).toHaveTextContent('丙')
  clickMainTab(fireEvent, 'agent')
  expect(liveView('乙')).toHaveAttribute('aria-pressed', 'true')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  await act(async () => source.emit('upsert', { session: { ...omp, state: 'working' } }))
  expect(list().getAllByRole('button', { name: /^移出 / }).map(item => item.getAttribute('aria-label')))
    .toEqual(['移出 乙', '移出 丙', '移出 甲'])
  expect(selected()).toHaveTextContent('乙')
  const [third, second, first] = snapshot.entries
  fireEvent.click(button('移出 乙'))
  expect(removal()).toHaveTextContent('解除后将清空该会话的批注及回复草稿。')
  expect(removal()).toHaveTextContent('关闭会话将终止对应终端，保留历史记录。')
  fireEvent.click(choice('取消'))
  expect(removals).toEqual([])
  expect(selected()).toHaveTextContent('乙')
  expect(draft()).toHaveValue('乙的草稿')
  fireEvent.click(button('移出 乙'))
  await act(async () => { fireEvent.click(choice('仅解除')) })
  expect(selected()).toHaveTextContent('甲')
  expect(draft()).toHaveValue('甲的草稿')
  await reader().findByText('旧回答')
  change('')
  await act(async () => { fireEvent.blur(draft()) })
  fireEvent.click(button('移出 甲'))
  await act(async () => { fireEvent.click(choice('仅解除')) })
  expect(selected()).toHaveTextContent('丙')
  fireEvent.click(button('移出 丙'))
  await act(async () => { fireEvent.click(choice('仅解除')) })
  expect(removals).toEqual([second, first, third].map(({ id }) => ({ action: 'remove', id, confirmed: true })))
  expect(screen.getByRole('tabpanel', { name: 'agent' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  expect(liveView('乙')).toHaveAttribute('aria-pressed', 'false')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  expect(draft()).toHaveValue('')
  expect(selected()).toHaveTextContent('工作中')
})

it('groups by live state without losing draft focus and uses the registered directory before history', async () => {
  const { source, snapshot } = await mount(page)
  await reader().findByText('旧回答')
  const extra = [
    { ...omp, sessionId: 'idle', displayName: '空闲项', state: 'idle' },
    { ...omp, sessionId: 'sync', displayName: '同步项', state: undefined },
    { ...omp, sessionId: 'late', displayName: '刚加入' },
    omp,
  ]
  const entries = extra.map(({ harness, sessionId, displayName }) => ({
    ...snapshot.entries[0], id: sessionId, harness, sessionId, displayName,
  }))
  snapshot.entries[0].historyCwd = 'D:/original'
  snapshot.entries.unshift(...entries)
  snapshot.revision++
  await act(async () => source.emit('snapshot', { sessions: [pi, ...extra], shutdown, viewer: snapshot }))
  const names = () => list().getAllByRole('button', { name: /^移出 / }).map(row => row.getAttribute('aria-label')!.slice(3))
  expect(names()).toEqual(['刚加入', '乙', '空闲项', '同步项', '甲'])
  expect(list().getByText('同步中')).toBeVisible()
  expect(list().queryByRole('region', { name: '未接入' })).toBeNull()
  expect(selected()).toHaveTextContent('work')
  change('不要丢失')
  draft().focus()
  const update = async (session: typeof pi) => act(async () => source.emit('upsert', { session }))
  await update({ ...pi, state: 'awaiting-input' })
  await update(omp)
  expect(names()).toEqual(['甲', '刚加入', '乙', '空闲项', '同步项'])
  expect(list().queryByRole('region', { name: '工作中' })).toBeNull()
  expect(draft()).toHaveFocus()
  expect(draft()).toHaveValue('不要丢失')
  expect(selected()).toHaveTextContent('甲')
  act(() => source.fail())
  expect(names()).toEqual(['甲', '刚加入', '乙', '空闲项', '同步项'])
  expect(list().getByRole('status')).toHaveTextContent('可能已过期')
  await act(async () => source.emit('snapshot', { sessions: [{ ...pi, online: false, cwd: 'D:/last' }, ...extra], shutdown, viewer: snapshot }))
  expect(selected()).toHaveTextContent('last')
  expect(selected()).toHaveTextContent('未接入')
  await act(async () => source.emit('remove', pi))
  expect(selected()).toHaveTextContent('original')
  expect(names()).toEqual(['刚加入', '乙', '空闲项', '同步项', '甲'])
  await act(async () => source.emit('remove', omp))
  expect(list().getByText('乙').closest('button')!.textContent).toBe('乙未接入')
})

it('shows only the selected native context, including zero and a cleared reading, without reloading the conversation', async () => {
  const { source, snapshot, reads } = await mount(page)
  await reader().findByText('旧回答')
  const meter = button('上下文 --')
  expect(meter).toHaveTextContent('--')
  expect(working()).toBeVisible()
  const entry = snapshot.entries[0]
  entry.contextUsage = { tokens: 12_345, contextWindow: 100_000 }
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(meter).toHaveTextContent(/^12\.3K \/ 100K\s*12\.3%$/)
  expect(meter.querySelector('[data-tick]')).toBeNull()
  act(() => meter.focus())
  expect(meter).toHaveAccessibleDescription(/12,345 \/ 100,000/)
  expect(screen.getByRole('tooltip')).not.toHaveTextContent(/压缩|阈值/)
  fireEvent.keyDown(meter, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(reads).toHaveLength(1)

  clickMainTab(fireEvent, 'agent')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  const second = button('上下文 --')
  expect(working()).toBeNull()
  snapshot.entries[0].contextUsage = { tokens: 0, contextWindow: 200_000 }
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(second).toHaveAccessibleName('上下文 0 / 200K 0.0%')
  fireEvent.click(second)
  expect(screen.getByRole('tooltip')).toHaveTextContent('0 / 200,000')
  fireEvent.click(list().getByText('甲'))
  expect(screen.queryByRole('tooltip')).toBeNull()
  const first = button('上下文 12.3K / 100K 12.3%')
  delete entry.contextUsage
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(first).toHaveAccessibleName('上下文 --')
  expect(first).not.toHaveTextContent('%')
  await reader().findByText('旧回答')
})

it('uses the current provider’s budget and updates open details when only the provider changes', async () => {
  const { source, snapshot, reads } = await mount(page)
  await reader().findByText('旧回答')
  const meter = button('上下文 --')
  const report = (provider?: string, budget?: number) => {
    snapshot.entries[0].contextUsage = { tokens: 340_001, contextWindow: 1_000_000, provider, budget }
    snapshot.revision++
    act(() => source.emit('viewer', snapshot))
  }
  report('openai-codex', 272_000)
  expect(meter).toHaveAccessibleName('上下文 340K / 272K 125.0%')
  expect(meter.querySelector('.context-meter-fill')).toHaveStyle({ width: '100%' })
  fireEvent.mouseEnter(meter)
  const details = screen.getByRole('tooltip')
  expect(details).toHaveTextContent(/当前占用 \/ 预算.*340,001 \/ 272,000/)
  expect(details).toHaveTextContent(/模型窗口.*1,000,000/)
  expect(details).toHaveTextContent(/供应商.*openai-codex/)
  report('deepseek', 450_000)
  expect(meter).toHaveAccessibleName('上下文 340K / 450K 75.6%')
  expect(details).toHaveTextContent('340,001 / 450,000')
  expect(details).toHaveTextContent('deepseek')
  report('custom', 450_000)
  expect(details).toHaveTextContent('custom')
  report('custom')
  expect(meter).toHaveAccessibleName('上下文 340K / 1000K 34.0%')
  expect(details).toHaveTextContent('340,001 / 1,000,000')
  report()
  expect(details).toHaveTextContent(/供应商.*未知/)
  expect(meter).toHaveAccessibleName('上下文 340K / 1000K 34.0%')
  expect(reads).toHaveLength(1)
})

it('colors Viewer usage by the unrounded ratio for both budgets and full windows', async () => {
  const { source, snapshot } = await mount(page)
  await reader().findByText('旧回答')
  const meter = button('上下文 --')
  for (const policy of [{ contextWindow: 20_000, provider: 'custom', budget: 10_000 }, { contextWindow: 10_000 }]) {
    for (const [tokens, percent, level] of [
      [3599, '36.0%', 'muted'], [3600, '36.0%', 'positive'],
      [6399, '64.0%', 'positive'], [6400, '64.0%', 'warning'],
      [8199, '82.0%', 'warning'], [8200, '82.0%', 'negative'],
      [12_346, '123.5%', 'negative'],
    ] as const) {
      snapshot.entries[0].contextUsage = { ...policy, tokens }
      snapshot.revision++
      act(() => source.emit('viewer', snapshot))
      expect(meter).toHaveTextContent(percent)
      expect(meter.closest('[data-level]')).toHaveAttribute('data-level', level)
    }
  }
})

it('keeps the last good reading on invalid frames and distinguishes offline from an interrupted feed', async () => {
  const { source, snapshot } = await mount(page)
  await reader().findByText('旧回答')
  const entry = snapshot.entries[0]
  entry.contextUsage = { tokens: 75, contextWindow: 100 }
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  const meter = button('上下文 75 / 100 75.0%')
  for (const contextUsage of [{ tokens: -1, contextWindow: 100 }, { tokens: 1.5, contextWindow: 100 },
    { tokens: 0, contextWindow: 0 }, { tokens: 100 }, { contextWindow: 100 },
    { tokens: 1, contextWindow: 100, provider: 42 }, { tokens: 1, contextWindow: 100, provider: ' ' },
    { tokens: 1, contextWindow: 100, budget: 80 }, { tokens: 1, contextWindow: 100, provider: 'custom', budget: 0 },
    { tokens: 1, contextWindow: 100, provider: 'custom', budget: 101 }]) {
    act(() => source.emit('viewer', { ...snapshot, revision: ++snapshot.revision, entries: [{ ...entry, contextUsage }] }))
    expect(meter).toHaveAccessibleName('上下文 75 / 100 75.0%')
  }
  await act(async () => source.emit('remove', pi))
  expect(meter).toHaveTextContent('离线 · 上次上报')
  act(() => source.fail())
  expect(meter).toHaveTextContent('连接中断 · 上次上报')
  fireEvent.click(meter)
  expect(screen.getByRole('tooltip')).toHaveTextContent(/上次上报.*75 \/ 100/)
  delete entry.contextUsage
  snapshot.revision++
  await act(async () => source.emit('snapshot', { sessions: [pi], shutdown, viewer: snapshot }))
  expect(meter).toHaveAccessibleName('上下文 --')
  expect(screen.getByRole('tooltip')).not.toHaveTextContent(/上次上报|75 \/ 100/)
})

it('opens exact usage from the mobile header while keeping the session state and refresh failure visible', async () => {
  vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  let fail = false
  const { source, snapshot } = await mount(() => fail ? new Response(null, { status: 500 }) : page())
  await reader().findByText('旧回答')
  const header = within(screen.getByRole('button', { name: '切换会话' }).closest('header')!)
  const meter = header.getByRole('button', { name: '上下文 --' })
  snapshot.entries[0].contextUsage = { tokens: 53_211, contextWindow: 200_000, provider: 'custom', budget: 100_000 }
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(meter).toHaveTextContent(/^53\.2K \/ 100K\s*53\.2%$/)
  fireEvent.click(meter)
  const details = screen.getByRole('tooltip')
  expect(details).toHaveTextContent('53,211 / 100,000')
  expect(details).toHaveTextContent(/模型窗口.*200,000/)
  expect(details).toHaveTextContent(/供应商.*custom/)
  fireEvent.click(meter)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fail = true
  fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  expect(await header.findByRole('alert')).toHaveTextContent('刷新失败')
  expect(header.getByText('工作中')).toBeVisible()
  expect(working()).toBeVisible()
  expect(meter).toHaveTextContent('53.2%')
  act(() => source.fail())
  expect(header.getByText('连接中断')).toBeVisible()
  expect(working()).toBeNull()
  expect(meter).toHaveTextContent('上次上报')
  expect(header.getByRole('alert')).toBeVisible()
})

it('keeps a draft received from another viewer while removal of an empty entry awaits confirmation', async () => {
  const { source, snapshot, removals } = await mount(page)
  await reader().findByText('旧回答')
  expect(draft()).toHaveValue('')
  fireEvent.click(button('移出 甲'))
  snapshot.entries[0].text = '另一端的回复'
  snapshot.entries[0].draftVersion++
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  fireEvent.click(choice('取消'))
  expect(removals).toEqual([])
  expect(draft()).toHaveValue('另一端的回复')
  expect(selected()).toHaveTextContent('甲')
})

it('tracks the unselected Session’s live state and closes only its entry once, even when native IDs match', async () => {
  const pending = Promise.withResolvers<void>()
  const { source, snapshot, removals } = await mount(page, { close: () => pending.promise })
  await reader().findByText('旧回答')
  const { id } = snapshot.entries[0]
  const target = { ...pi, canClose: true }
  act(() => source.emit('upsert', { session: target }))
  clickMainTab(fireEvent, 'agent')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  change('乙的草稿')
  fireEvent.click(button('移出 甲'))
  expect(removal()).toHaveTextContent('甲')
  expect(removal()).toHaveTextContent('PI · same')
  expect(closeSession()).toHaveAttribute('data-variant', 'danger-confirm')
  for (const state of ['idle', 'awaiting-input']) {
    act(() => source.emit('upsert', { session: { ...target, state } }))
    expect(closeSession()).toHaveAttribute('data-variant', 'warning')
  }
  act(() => source.emit('upsert', { session: target }))
  expect(closeSession()).toHaveAttribute('data-variant', 'danger-confirm')
  await act(async () => { fireEvent.click(closeSession()) })
  expect(choice('关闭中…')).toBeDisabled()
  expect(choice('仅解除')).toBeDisabled()
  expect(choice('取消')).toBeDisabled()
  fireEvent.click(choice('关闭中…'))
  fireEvent.click(choice('仅解除'))
  expect(removals).toEqual([{ action: 'close', id }])
  expect(list().getByText('甲')).toBeVisible()
  await act(async () => { pending.resolve() })
  expect(screen.queryByRole('dialog', { name: '确认解除 view？' })).toBeNull()
  expect(list().queryByText('甲')).toBeNull()
  expect(selected()).toHaveTextContent('乙')
  expect(draft()).toHaveValue('乙的草稿')
  expect(removals).toEqual([{ action: 'close', id }])
})

it('shows the host failure in the dialog and keeps the Session, draft and annotations', async () => {
  const closeError = '目标终端已变化，未关闭会话。'
  const { source, snapshot, removals } = await mount(notesPage, { close: () => ({ closeError }) })
  await reader().findByText('旧回答')
  act(() => source.emit('upsert', { session: { ...pi, canClose: true } }))
  annotate('保留批注')
  change('保留回复')
  fireEvent.click(button('移出 甲'))
  await act(async () => { fireEvent.click(closeSession()) })
  expect(within(removal()).getByRole('alert')).toHaveTextContent(closeError)
  expect(closeSession()).toBeEnabled()
  expect(choice('仅解除')).toBeEnabled()
  fireEvent.click(choice('取消'))
  expect(selected()).toHaveTextContent('甲')
  expect(draft()).toHaveValue('保留回复')
  expect(reader().getByText('保留批注')).toBeVisible()
  expect(removals).toEqual([{ action: 'close', id: snapshot.entries[0].id }])
})

it.each(['desktop', 'mobile'])('allows only removal without live, online close support (%s)', async layout => {
  if (layout === 'mobile') vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const { source, snapshot, removals } = await mount(page)
  await reader().findByText('旧回答')
  const { id } = snapshot.entries[0]
  if (layout === 'mobile') fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
  fireEvent.click(button('移出 甲'))
  expect(closeSession()).toBeDisabled()
  expect(closeSession()).toHaveAccessibleDescription('当前终端不支持关闭此会话。')
  expect(choice('仅解除')).toBeEnabled()
  const session = { ...pi, canClose: true }
  await act(async () => source.emit('upsert', { session: { ...session, online: false } }))
  expect(closeSession()).toBeDisabled()
  expect(closeSession()).toHaveAccessibleDescription('会话离线，无法关闭。')
  await act(async () => source.emit('upsert', { session }))
  expect(closeSession()).toBeEnabled()
  act(() => source.fail())
  expect(closeSession()).toBeDisabled()
  expect(closeSession()).toHaveAccessibleDescription('连接已中断，无法确认会话状态。')
  await act(async () => source.emit('snapshot', { sessions: [pi, omp], shutdown, viewer: snapshot }))
  await act(async () => { fireEvent.click(choice('仅解除')) })
  expect(removals).toEqual([{ action: 'remove', id, confirmed: true }])
  expect(screen.getByRole('tabpanel', { name: 'agent' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
})

it('applies a stale close response without retrying against a replacement entry for the same Session', async () => {
  const { source, snapshot, removals } = await mount(page)
  await reader().findByText('旧回答')
  act(() => source.emit('upsert', { session: { ...pi, canClose: true } }))
  fireEvent.click(button('移出 甲'))
  const original = snapshot.entries[0]
  snapshot.entries[0] = { ...original, id: 'replacement', text: '重新加入后的回复', draftVersion: 1 }
  snapshot.revision++
  await act(async () => { fireEvent.click(closeSession()) })
  expect(removals).toEqual([{ action: 'close', id: original.id }])
  expect(screen.queryByRole('dialog', { name: '确认解除 view？' })).toBeNull()
  expect(selected()).toHaveTextContent('甲')
  expect(draft()).toHaveValue('重新加入后的回复')
})

it('reads just the selected Session, preserves repeated input and replaces the entire paged branch', async () => {
  const before = window.location.href
  const older = { ...prompt, id: 'prior', timestamp: null }
  const responses = [
    Response.json({ cwd: 'D:/work', messages: [prompt, answer], hasMore: true }),
    Response.json({ cwd: 'D:/work', messages: [older, prompt, answer], hasMore: false }),
    Response.json({ cwd: 'D:/work', messages: [older, prompt, { id: 'new', role: 'assistant', text: '# 新回答' }], hasMore: false }),
  ]
  const { reads } = await mount(() => responses.shift()!)
  expect(await reader().findByRole('heading', { name: '旧回答' })).toBeVisible()
  const input = reader().getByRole('article', { name: '用户' })
  expect(within(input).getByRole('heading', { name: '原文' })).toBeVisible()
  expect(within(input).getByText('继续')).toBeVisible()
  fireEvent.click(within(input).getByRole('button', { name: '原文' }))
  expect(input.querySelector('pre')!.textContent).toBe(prompt.text)
  expect(input.querySelector('time')).toHaveAttribute('datetime', '2026-01-03T00:00:00.000Z')
  expect(reader().getByRole('article', { name: '助手' }).querySelector('time')).toHaveAttribute('datetime', '2023-11-14T22:13:20.000Z')
  expect(selected()).toHaveTextContent('甲')
  expect(selected()).not.toHaveTextContent('已接入')
  expect(selected()).toHaveTextContent('工作中')
  expect(list().queryByText('乙')).toBeNull()
  fireEvent.click(button('收起侧栏'))
  expect(reader().queryByRole('navigation')).toBeNull()
  fireEvent.click(button('展开侧栏'))
  await act(async () => { fireEvent.click(button('加载更早消息')) })
  expect(reader().getAllByRole('article', { name: '用户' })[0].querySelector('time')).toBeNull()
  expect(reader().queryByRole('button', { name: '加载更早消息' })).toBeNull()
  fireEvent.click(button('刷新'))
  expect(await reader().findByRole('heading', { name: '新回答' })).toBeVisible()
  expect(reader().queryByText('旧回答')).toBeNull()
  expect(reader().getAllByRole('article').map(row => row.getAttribute('aria-label'))).toEqual(['用户', '用户', '助手'])
  expect(reads.map(input => Object.fromEntries(new URL(input, location.origin).searchParams))).toEqual([
    { harness: 'pi', sessionId: 'same', limit: '40', view: 'context' },
    { harness: 'pi', sessionId: 'same', limit: '80', view: 'context', from: 'question' },
    { harness: 'pi', sessionId: 'same', limit: '80', view: 'context', from: 'prior' },
  ])
  expect(reader().queryByRole('button', { name: '完整对话' })).toBeNull()
  expect(window.location.href).toBe(before)
  clickMainTab(fireEvent, 'agent')
  expect(screen.getByRole('tab', { name: '当前会话', selected: true })).toBeVisible()
})

it('reads compact text as folded basic Markdown, never an interactive reply or image, and copies the source', async () => {
  const summary = '# 待办\n\n- 第一项\n- 第二项\n\nQ7：完成了吗？\n\n![图](D:/owned.png)\n\n```mermaid\nflowchart LR\n```\n\n```html\n<img src="/hidden">\n```\n\n<img src="/raw">\n'
  const current = { id: 'K', mode: 'soft', timestamp: prompt.timestamp, tokensBefore: 12345, summary }
  const { reads, imageReads } = await mount(() => Response.json({ cwd: pi.cwd, messages: [questions], hasMore: false, compact: { current } }), { initial: '乙' })
  await reader().findByText('旧回答')
  expect(button('当前上下文')).toHaveAttribute('aria-pressed', 'true')
  expect(button('压缩摘要')).toHaveAttribute('aria-expanded', 'false')
  expect(reader().queryByRole('heading', { name: '待办' })).toBeNull()
  fireEvent.click(button('压缩摘要'))
  const details = reader().getByRole('region', { name: '最近一次压缩' })
  expect(details).toHaveTextContent('Soft')
  expect(details).toHaveTextContent(/12,?345/)
  expect(details.querySelector('time')).toHaveAttribute('datetime', prompt.timestamp)
  expect(within(details).getByRole('heading', { name: '待办' })).toBeVisible()
  expect(within(details).getAllByRole('listitem').map(row => row.textContent)).toEqual(['第一项', '第二项'])
  expect(details.querySelector('article, img, iframe, pre svg')).toBeNull()
  expect(details.querySelectorAll('pre code')).toHaveLength(2)
  expect(within(details).queryByRole('button', { name: /批注|目录|预览/ })).toBeNull()
  expect(button('Q1 批注')).toBeEnabled()
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await act(async () => { fireEvent.click(button('复制摘要')) })
  expect(writeText).toHaveBeenCalledWith(summary)
  expect(imageReads).toEqual([])
  expect(reads).toHaveLength(1)
})

it('shows only available SnapCompact stats and omits broken optional fields without discarding the context', async () => {
  let current: object = { id: 'K', mode: 'snapcompact', frames: 2, characters: 1200, truncated: 80, summary: '归档阅读说明' }
  await mount(() => Response.json({ cwd: pi.cwd, messages: [answer], hasMore: false, compact: { current } }))
  await reader().findByText('旧回答')
  const details = () => reader().getByRole('region', { name: '最近一次压缩' })
  expect(details()).toHaveTextContent('SnapCompact')
  expect(details()).toHaveTextContent(/1,?200 字符/)
  expect(details()).toHaveTextContent('2 帧')
  expect(details()).toHaveTextContent('截断 80')
  expect(details()).not.toHaveTextContent('归档阅读说明')
  expect(reader().queryByRole('button', { name: '压缩摘要' })).toBeNull()
  current = { id: 'L', mode: 'snapcompact', frames: 0, characters: -10, timestamp: 'bad', truncated: '80' }
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(details()).toHaveTextContent('0 帧')
  expect(details()).not.toHaveTextContent(/字符|截断|Invalid|bad/)
  current = { id: 'M', summary: {}, tokensBefore: 0, frames: 5 }
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(details()).toHaveTextContent(/压缩前 0/)
  expect(details()).toHaveTextContent('5 帧')
  expect(details()).not.toHaveTextContent(/Soft|SnapCompact/)
  expect(reader().queryByRole('button', { name: '复制摘要' })).toBeNull()
  expect(reader().getByText('旧回答')).toBeVisible()
})

it('locates an unloaded kept message in full history, separating successive and trailing compact markers from messages', async () => {
  const early = { ...prompt, id: 'D', text: '起点', kept: true }
  const kept = { ...answer, id: 'E', text: '保留回答', kept: true }
  const after = { ...prompt, id: 'F', text: '后续对话' }
  const range = { firstKeptMessageId: 'D', lastKeptMessageId: 'E' }
  const markers = [{ id: 'K', beforeMessageId: 'F', timestamp: prompt.timestamp }, { id: 'L', beforeMessageId: 'F' }, { id: 'M' }]
  const { reads, sends } = await mount(query => {
    const full = query.get('view') === 'full'
    const earlier = query.get('from') === 'D'
    return Response.json({ cwd: pi.cwd, hasMore: full && !earlier,
      messages: full ? earlier ? [early, kept, after] : [kept, after] : [after],
      compact: full ? { ...range, markers } : { current: { id: 'M', summary: '最新摘要' } } })
  })
  await reader().findByText('后续对话')
  await act(async () => { fireEvent.click(button('完整对话')) })
  expect(button('完整对话')).toHaveAttribute('aria-pressed', 'true')
  expect(reader().queryByText('起点')).toBeNull()
  expect(reader().queryByRole('button', { name: '压缩摘要' })).toBeNull()
  await act(async () => { fireEvent.click(button('定位保留起点')) })
  expect(reader().getByText('起点')).toBeVisible()
  const region = reader().getByRole('region', { name: '对话正文' })
  expect(Array.from(region.querySelectorAll('article, [data-compact-id]'), row => row.getAttribute('data-message-id') ?? row.getAttribute('data-compact-id'))).toEqual(['D', 'E', 'K', 'L', 'F', 'M'])
  expect(Array.from(region.querySelectorAll('article[data-kept=true]'), row => row.getAttribute('data-message-id'))).toEqual(['D', 'E'])
  expect(region.querySelector('[data-compact-id="K"] time')).toHaveAttribute('datetime', prompt.timestamp)
  expect(region.querySelector('[data-kept-start=true]')).toHaveAttribute('data-message-id', 'D')
  expect(new URL(reads.at(-1)!, location.origin).searchParams.get('from')).toBe('D')
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(button('完整对话')).toHaveAttribute('aria-pressed', 'true')
  clickMainTab(fireEvent, 'agent')
  clickMainTab(fireEvent, 'viewer')
  await reader().findByText('后续对话')
  expect(button('当前上下文')).toHaveAttribute('aria-pressed', 'true')
  expect(new URL(reads.at(-1)!, location.origin).searchParams.get('view')).toBe('context')
  expect(sends).toEqual([])
})

it('explains fallback to full history without inventing a kept range or showing a stale summary', async () => {
  const fallback = '压缩记录缺少有效的保留起点。已显示完整对话。'
  await mount(() => Response.json({ cwd: pi.cwd, messages: [prompt, answer], hasMore: false, compact: { fallback, markers: [{ id: 'K' }] } }))
  await reader().findByText('旧回答')
  expect(reader().getByText(fallback)).toBeVisible()
  expect(reader().queryByRole('button', { name: '压缩摘要' })).toBeNull()
  expect(reader().queryByRole('button', { name: '定位保留起点' })).toBeNull()
  expect(reader().getAllByRole('article')).toHaveLength(2)
})

it('rejects invalid compact record identities instead of treating a malformed page as verified', async () => {
  await mount(() => Response.json({ cwd: pi.cwd, messages: [answer], hasMore: false, compact: { current: { id: 42 } } }))
  expect(await reader().findByText(/无法读取对话/)).toBeVisible()
  expect(reader().queryByText('旧回答')).toBeNull()
})

it('collects earlier branch notes even when the complete context contains no earlier page', async () => {
  const earlier = { ...answer, id: 'early', text: 'Q2：较早问题？' }
  const later = { ...answer, text: 'Q8：近期问题？' }
  await mount(query => query.get('view') === 'full'
    ? Response.json({ cwd: pi.cwd, hasMore: false, messages: [earlier, later], compact: { markers: [{ id: 'K', beforeMessageId: later.id }] } })
    : Response.json({ cwd: pi.cwd, hasMore: false, messages: [later], compact: { current: { id: 'K' } } }),
  { branch: () => [earlier.id, later.id] })
  await reader().findByText(/近期问题/)
  change('原稿')
  annotate('近期答案', button('Q8 批注'))
  await act(async () => { fireEvent.click(button('完整对话')) })
  annotate('早期答案', button('Q2 批注'))
  await act(async () => { fireEvent.click(button('当前上下文')) })
  expect(reader().queryByText('早期答案')).toBeNull()
  expect(draft()).toHaveValue('原稿')
  await act(async () => { fireEvent.click(button('汇总批注 (2)')) })
  expect(draft()).toHaveValue('原稿\nQ2 早期答案\nQ8 近期答案\n')
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
})

it('does not restore discarded answers after returning from an empty compact context', async () => {
  const other = { ...answer, id: 'side', text: 'Q3：侧枝问题？' }
  let side = true
  let empty = false
  const { source, snapshot } = await mount(() => Response.json({ cwd: pi.cwd, hasMore: false, messages: empty ? [] : [side ? other : questions],
    compact: empty ? { current: { id: 'K' } } : undefined }), { branch: () => [side ? other.id : answer.id] })
  await reader().findByText(/侧枝问题/)
  annotate('侧枝答案', button('Q3 批注'))
  side = false
  snapshot.entries[0].annotations = []
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  await act(async () => { fireEvent.click(button('刷新')) })
  annotate('原分支答案')
  empty = true
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(reader().getByText('暂无对话消息。')).toBeVisible()
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('Q1 原分支答案\n')
  empty = false
  side = true
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(reader().queryByText('侧枝答案')).toBeNull()
  expect(button('Q3 批注')).toBeVisible()
})

it('rereads once after a compact sequence advances between idle frames and picks up a late record in the chosen view', async () => {
  let saved = false
  const { source, reads } = await mount(query => Response.json({ cwd: pi.cwd, messages: [answer], hasMore: false,
    compact: query.get('view') === 'full' ? { markers: saved ? [{ id: 'K' }, { id: 'L' }] : [{ id: 'K' }] } : { current: { id: 'K' } } }))
  await reader().findByText('旧回答')
  const report = (compactSequence: number) => act(async () => source.emit('upsert', { session: { ...pi, compactStatus: 'idle', compactSequence } }))
  await report(0)
  await act(async () => { fireEvent.click(button('完整对话')) })
  vi.useFakeTimers()
  const count = reads.length
  await report(1)
  expect(reads).toHaveLength(count + 1)
  saved = true
  await report(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(reads).toHaveLength(count + 2)
  expect(reader().getByRole('region', { name: '对话正文' }).querySelector('[data-compact-id="L"]')).toBeVisible()
  expect(button('完整对话')).toHaveAttribute('aria-pressed', 'true')
})

it.each([true, false])('pages only on demand until it finds the latest user input or runs out of history (user: %s)', async found => {
  const earlier = { ...answer, id: 'earlier', text: '较早回答' }
  const first = found ? prompt : { ...answer, id: 'first', text: '最早回答' }
  const limits: number[] = []
  await mount(query => {
    const limit = Number(query.get('limit'))
    limits.push(limit)
    const messages = limit === 40 ? [answer] : limit === 80 ? [earlier, answer] : [first, earlier, answer]
    return Response.json({ cwd: pi.cwd, messages, hasMore: limit < 160 || (limit === 160 && found) })
  })
  await reader().findByText('旧回答')
  const jump = () => button('最近用户回复')
  expect(limits).toEqual([40])
  await act(async () => { fireEvent.click(jump()) })
  if (found) {
    expect(reader().getByRole('article', { name: '用户' })).toBeVisible()
    expect(jump()).toBeEnabled()
    fireEvent.click(jump())
  } else {
    expect(reader().getByText('最早回答')).toBeVisible()
    expect(jump()).toBeDisabled()
  }
  expect(limits).toEqual([40, 80, 160])
})

it('recognizes only assistant question blocks and collects by source position rather than number or edit order', async () => {
  const text = ['❓ **Q9 - 布局**：保持吗？', '➡️ 建议是。', '**Q12 - 输入**：多行吗？',
    '### Q3 - 标题', '❓ **Q01** - **颜色**：保留吗？', 'Q1–Q8 已确认', '根据 Q8：继续。',
    '> Q4：引用', '```text\nQ5：示例\n```', '`Q6：示例`', '普通正文'].join('\n\n')
  const messages = [{ ...prompt, text: 'Q7：用户输入' }, answer, { ...questions, id: 'many', text },
    { ...answer, id: 'later', text: 'Q9：后续回答' }]
  const { sends } = await mount(() => Response.json({ cwd: pi.cwd, messages, hasMore: false }), {
    branch: () => messages.map(message => message.id),
  })
  await reader().findByText(/后续回答/)
  expect(reader().getAllByRole('button', { name: / 批注$/ }).map(item => item.getAttribute('aria-label')))
    .toEqual(['Q9 批注', 'Q12 批注', 'Q3 批注', 'Q01 批注', 'Q9 批注'])
  annotate('补充说明', reader().getAllByRole('button', { name: 'Q9 批注' })[1])
  annotate('颜色', button('Q01 批注'))
  annotate('先核对\n  再执行', button('Q9 批注'))
  change('我的意见')
  await act(async () => { fireEvent.click(button('汇总批注 (3)')) })
  expect(draft()).toHaveValue('我的意见\nQ9 先核对\n  再执行\nQ01 颜色\nQ9 补充说明\n')
  expect(draft()).toHaveFocus()
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  expect(reader().queryByText('补充说明')).toBeNull()
  expect(sends).toEqual([])
})

it('allows whitespace after a marked question number without treating plain summaries as questions', async () => {
  const text = [
    '❓ **Q1** 手机端是否也应该把 Brick 拆成独立一级菜单，与桌面端保持一致？',
    '❓ **Q2** 手机端快捷导航第一组是否直接扩展为六个入口？',
    '❓ **Q3** 拆分后，Suite 和 Brick 是否完全沿用桌面端的交互规则？',
    '❓ Q4 手机端导航布局', '### ❓ Q5. 交接入口是否放在当前会话的顶部操作区？',
    'Q1 已确认', 'Q2 采用第二种方案', 'Q1–Q8 已确认', 'Q6. 普通正文', '❓ Q7.1 子项', '❓ Q8.',
  ].join('\n\n')
  await mount(() => Response.json({ cwd: omp.cwd, messages: [{ ...answer, text }], hasMore: false }), { initial: '乙' })
  const buttons = await reader().findAllByRole('button', { name: / 批注$/ })
  expect(buttons.map(item => item.getAttribute('aria-label'))).toEqual(['Q1 批注', 'Q2 批注', 'Q3 批注', 'Q4 批注', 'Q5 批注'])
})

it('keeps editing and saved answers after the recommendation and before the next top-level boundary', async () => {
  const text = ['Q1：是否启用？', '> ---', '```text\n---\n```', '建议启用。', '---', '题间说明',
    '### Q2 - 重试', '最多重试两次。', 'Q3：是否记录？', '建议记录。', '以上可直接回复。'].join('\n\n')
  await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...answer, text }], hasMore: false }))
  const last = await reader().findByText('以上可直接回复。')
  const rule = reader().getAllByRole('separator').at(-1)!
  fireEvent.click(button('Q1 批注'))
  expect(reader().getByText('建议启用。')).toAppearBefore(note())
  expect(note()).toAppearBefore(rule)
  fireEvent.change(note(), { target: { value: '同意启用' } })
  fireEvent.keyDown(note(), { key: 'Tab' })
  const saved = reader().getByText('同意启用')
  expect(reader().getByText('建议启用。')).toAppearBefore(saved)
  expect(saved).toAppearBefore(rule)
  expect(reader().getByText('最多重试两次。')).toAppearBefore(note())
  expect(note()).toAppearBefore(button('Q3 批注'))
  fireEvent.click(button('下一题'))
  expect(last).toAppearBefore(note())
  fireEvent.change(note(), { target: { value: '同意记录' } })
  fireEvent.click(button('完成'))
  expect(last).toAppearBefore(reader().getByText('同意记录'))
})

it('starts midway, protects IME and multiline editing, keeps ArrowUp in the textarea and skips empty answers', async () => {
  const text = 'Q1：最早\n\nQ2：中间\n\nQ3：最后'
  const { sends } = await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...answer, text }], hasMore: false }))
  await reader().findByRole('button', { name: 'Q3 批注' })
  fireEvent.click(button('Q2 批注'))
  expect(note()).toHaveValue('是')
  expect(note()).toHaveFocus()
  fireEvent.keyDown(note(), { key: 'Tab', isComposing: true })
  fireEvent.keyDown(note(), { key: 'Escape', keyCode: 229 })
  expect(note()).toHaveAccessibleName('Q2 批注内容')
  fireEvent.change(note(), { target: { value: '   ' } })
  fireEvent.keyDown(note(), { key: 'Tab' })
  expect(note()).toHaveAccessibleName('Q3 批注内容')
  fireEvent.change(note(), { target: { value: '两行\n答案' } })
  expect(fireEvent.keyDown(note(), { key: 'ArrowUp' })).toBe(true)
  expect(note()).toHaveAccessibleName('Q3 批注内容')
  note().setSelectionRange(1, 1)
  expect(fireEvent.keyDown(note(), { key: 'ArrowUp' })).toBe(true)
  expect(note()).toHaveAccessibleName('Q3 批注内容')
  expect(note()).toHaveValue('两行\n答案')
  fireEvent.keyDown(note(), { key: 'Escape' })
  fireEvent.click(button('Q3 已批注'))
  expect([note().selectionStart, note().selectionEnd]).toEqual([0, note().value.length])
  fireEvent.keyDown(note(), { key: 'Tab' })
  expect(button('汇总批注 (1)')).toHaveFocus()
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('Q3 两行\n答案\n')
  expect(sends).toEqual([])
})

it('shares one answer for a repeated question number across an image in the same message', async () => {
  const before = 'Q1：图片之前\n\n'
  const message = { ...answer, text: before + 'Q1：图片之后', images: [{ offset: before.length, src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }] }
  await mount(() => Response.json({ cwd: pi.cwd, messages: [message], hasMore: false }))
  await reader().findByText(/图片之后/)
  fireEvent.click(reader().getAllByRole('button', { name: 'Q1 批注' })[0])
  expect(reader().getByRole('img', { name: '会话图片' })).toAppearBefore(note())
  expect(note()).toAppearBefore(reader().getByText(/图片之后/))
  fireEvent.keyDown(note(), { key: 'Tab' })
  fireEvent.change(note(), { target: { value: '后一个' } })
  fireEvent.keyDown(note(), { key: 'Escape' })
  expect(reader().queryByRole('textbox', { name: /批注内容/ })).toBeNull()
  expect(reader().getAllByText('后一个')).toHaveLength(2)
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('Q1 后一个\n')
})

it('restores by label at a new separator when the Markdown layout changes', async () => {
  let text = 'Q7：原来的问题'
  await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...answer, text }], hasMore: false }))
  await reader().findByText(/原来的问题/)
  annotate('保留答案', button('Q7 批注'))
  text = '前言\n\nQ7：原来的问题\n\n补充说明\n\n---\n\nQ2：其他问题'
  fireEvent.click(button('刷新'))
  const rule = await reader().findByRole('separator')
  const saved = await reader().findByText('保留答案')
  expect(reader().getByText('补充说明')).toAppearBefore(saved)
  expect(saved).toAppearBefore(rule)
  expect(button('Q7 已批注')).toBeVisible()
  expect(button('Q2 批注')).toBeVisible()
})

it('keeps notes with their Session and collects only answers in the active branch, even offline', async () => {
  const branch = { ...answer, id: 'branch', text: '另一分支\n\nQ1：保留吗？' }
  let switched = false
  const { source, sends, snapshot } = await mount(query => switched && query.get('harness') === 'pi'
    ? Response.json({ cwd: pi.cwd, messages: [prompt, branch], hasMore: false }) : notesPage(), {
    branch: entry => [switched && entry.harness === 'pi' ? branch.id : answer.id],
  })
  await reader().findByText('旧回答')
  fireEvent.click(button('Q1 批注'))
  fireEvent.change(note(), { target: { value: '原分支意见' } })
  clickMainTab(fireEvent, 'agent')
  await act(async () => { fireEvent.click(liveView('乙')) })
  await reader().findByText('旧回答')
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  annotate('乙的意见')
  fireEvent.click(list().getByText('甲'))
  expect(await reader().findByText('原分支意见')).toBeVisible()
  switched = true
  snapshot.entries.find(entry => entry.harness === 'pi')!.annotations = []
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  await act(async () => source.emit('upsert', { session: { ...pi, online: false } }))
  expect(reader().getByText('另一分支')).toBeVisible()
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  expect(draft()).not.toHaveAttribute('readonly')
  change('离线草稿\n')
  annotate('另一条意见')
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('离线草稿\nQ1 另一条意见\n')
  expect(button('发送')).toBeDisabled()
  switched = false
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(button('Q1 批注')).toBeVisible()
  expect(reader().queryByText('原分支意见')).toBeNull()
  expect(draft()).toHaveValue('离线草稿\nQ1 另一条意见\n')
  fireEvent.click(list().getByText('乙'))
  expect(await reader().findByText('乙的意见')).toBeVisible()
  expect(draft()).toHaveValue('')
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('Q1 乙的意见\n')
  expect(sends).toEqual([])
})

it('collects a saved answer that has moved beyond the current page without loading older messages', async () => {
  let paged = false
  const { reads, sends } = await mount(() => paged
    ? Response.json({ cwd: pi.cwd, messages: [{ ...answer, id: 'later', text: '后续消息' }], hasMore: true })
    : notesPage())
  await reader().findByText('旧回答')
  annotate('前页的答案')
  paged = true
  fireEvent.click(button('刷新'))
  expect(await reader().findByText('后续消息')).toBeVisible()
  expect(reader().queryByText('前页的答案')).toBeNull()
  const collect = await reader().findByRole('button', { name: '汇总批注 (1)' })
  await act(async () => { fireEvent.click(collect) })
  expect(draft()).toHaveValue('Q1 前页的答案\n')
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  expect(reads).toHaveLength(2)
  expect(sends).toEqual([])
})

it('blocks both send controls during background compression without blocking edits or legacy sessions', async () => {
  const { source, sends } = await mount(notesPage, { initial: '乙', send: () => 'submitted' })
  await reader().findByText('旧回答')
  change('草稿')
  expect(button('发送')).toBeEnabled()
  await act(async () => source.emit('upsert', { session: { ...omp, compactStatus: 'compacting', compactSequence: 0 } }))
  expect(button('发送')).toBeDisabled()
  change('继续编辑')
  await act(async () => { fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true }) })
  expect(sends).toEqual([])
  await act(async () => source.emit('upsert', { session: { ...omp, compactStatus: 'idle', compactSequence: 1 } }))
  expect(button('发送')).toBeEnabled()
  annotate('保留批注')
  expect(reader().queryByRole('button', {name: '发送'})).toBeNull()
  expect(draft()).toHaveValue('继续编辑')
  expect(button('汇总批注 (1)')).toBeEnabled()
})

it('removes a focused saved annotation when the server drops it, but keeps unsaved edits', async () => {
  const { source, snapshot } = await mount(notesPage, { initial: '乙' })
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  fireEvent.click(button('Q1 批注'))
  fireEvent.change(note(), { target: { value: '已保存' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(snapshot.entries[0].annotations[0].text).toBe('已保存')
  const entry = snapshot.entries[0]
  entry.annotations = []
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(note()).toHaveValue('')
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  fireEvent.change(note(), { target: { value: '正在输入' } })
  entry.annotations = [{ messageId: answer.id, label: 'Q1', text: '远程答案' }]
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  entry.annotations = []
  snapshot.revision++
  act(() => source.emit('viewer', snapshot))
  expect(note()).toHaveValue('正在输入')
})

it('preserves answers entered after sending and appends them only to the next draft', async () => {
  const pending = Promise.withResolvers<'submitted'>()
  const { sends } = await mount(notesPage, { initial: '乙', send: () => pending.promise })
  await reader().findByText('旧回答')
  change('第一条')
  await act(async () => { fireEvent.click(button('发送')) })
  change('下一条')
  annotate('新答案')
  await act(async () => { pending.resolve('submitted') })
  expect(draft()).toHaveValue('下一条')
  expect(reader().getByText('新答案')).toBeVisible()
  expect(reader().queryByRole('button', { name: '发送' })).toBeNull()
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveValue('下一条\nQ1 新答案\n')
  expect(sends).toEqual([{ harness: 'omp', sessionId: 'same', text: '第一条' }])
})

it('drops an obsolete answer omitted from its save acknowledgement even while the editor has focus', async () => {
  await mount(notesPage, { initial: '乙', branch: () => [] })
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  fireEvent.click(button('Q1 批注'))
  fireEvent.change(note(), { target: { value: '过期答案' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(note()).toHaveValue('')
  fireEvent.keyDown(note(), { key: 'Escape' })
  expect(button('Q1 批注')).toBeVisible()
  expect(button('发送')).toBeDisabled()
})

it.each(['desktop', 'mobile'])('requires explicit collection before a draft can be sent (%s)', async layout => {
  const mobile = layout === 'mobile'
  if (mobile) vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const { sends } = await mount(notesPage, { initial: '乙', send: () => 'submitted' })
  await reader().findByText('旧回答')
  change('已有草稿')
  expect(button('发送')).toBeEnabled()
  fireEvent.click(button('Q1 批注'))
  expect(note()).toHaveValue('是')
  expect(fireEvent.keyDown(note(), { key: 'Enter' })).toBe(true)
  fireEvent.change(note(), { target: { value: '答复' } })
  fireEvent.keyDown(note(), { key: 'Enter', ctrlKey: true })
  expect(note()).toHaveValue('答复')
  fireEvent.keyDown(note(), { key: 'Tab' })
  const summary = button('汇总批注 (1)')
  expect(summary).toHaveFocus()
  expect(fireEvent.keyDown(summary, { key: 'Enter', ctrlKey: true })).toBe(false)
  expect(reader().queryByRole('button', { name: '发送' })).toBeNull()
  if (mobile) fireEvent.click(button('全屏编辑'))
  expect(fireEvent.keyDown(draft(), { key: 'Enter' })).toBe(true)
  await act(async () => { fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true }) })
  expect(draft()).toHaveValue('已有草稿')
  expect(reader().queryByRole('button', { name: '发送' })).toBeNull()
  await act(async () => { fireEvent.click(button('汇总批注 (1)')) })
  expect(draft()).toHaveFocus()
  expect(draft()).toHaveValue('已有草稿\nQ1 答复\n')
  expect(button('发送')).toBeEnabled()
  expect(sends).toEqual([])
  await act(async () => { fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true }) })
  expect(sends).toEqual([{ harness: 'omp', sessionId: 'same', text: '已有草稿\nQ1 答复\n' }])
})

it('keeps mobile previous-question navigation explicit and collection available with the offline reply collapsed', async () => {
  vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const text = 'Q1：第一题\n\nQ2：第二题'
  const { source, sends } = await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...answer, text }], hasMore: false }))
  await reader().findByText(/第一题/)
  await act(async () => source.emit('upsert', { session: { ...pi, online: false } }))
  fireEvent.click(button('Q1 批注'))
  fireEvent.change(note(), { target: { value: '一' } })
  fireEvent.click(button('下一题'))
  expect(fireEvent.keyDown(note(), { key: 'ArrowUp' })).toBe(true)
  expect(note()).toHaveAccessibleName('Q2 批注内容')
  fireEvent.click(button('上一题'))
  expect(note()).toHaveValue('一')
  fireEvent.keyDown(note(), { key: 'Escape' })
  expect(reader().queryByRole('textbox', { name: '回复' })).toBeNull()
  expect(reader().queryByRole('button', { name: '发送' })).toBeNull()
  await act(async () => { fireEvent.click(button('汇总批注 (2)')) })
  expect(draft()).toHaveFocus()
  expect(draft()).toHaveValue('Q1 一\nQ2 是\n')
  expect(button('发送')).toBeDisabled()
  expect(sends).toEqual([])
})

it('cancels a send when the user starts annotating while the draft is being saved', async () => {
  const { sends } = await mount(notesPage, { initial: '乙', send: () => 'submitted' })
  await reader().findByText('旧回答')
  change('待保存')
  await act(async () => {
    fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
    fireEvent.click(button('Q1 批注'))
  })
  expect(sends).toEqual([])
  expect(draft()).toHaveValue('待保存')
  expect(note()).toHaveValue('是')
  expect(button('汇总批注 (1)')).toBeEnabled()
})

it('shows the pending annotation returned by a send conflict instead of treating it as a draft change', async () => {
  const deliver = vi.fn(() => 'submitted' as const)
  const { snapshot } = await mount(notesPage, { initial: '乙', send: deliver })
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  change('已保存草稿')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  snapshot.entries[0].annotations = [{ messageId: answer.id, label: 'Q1', text: '其他设备的答案' }]
  snapshot.revision++
  await act(async () => { fireEvent.click(button('发送')) })
  expect(deliver).not.toHaveBeenCalled()
  expect(reader().getByText('请先汇总批注，再发送回复。')).toBeVisible()
  expect(reader().getByText('其他设备的答案')).toBeVisible()
  expect(draft()).toHaveValue('已保存草稿')
  expect(button('汇总批注 (1)')).toBeEnabled()
  expect(reader().queryByRole('button', { name: '发送' })).toBeNull()
})

it('deletes notes explicitly and confirms removal of an annotated Session even with an empty draft', async () => {
  const { removals } = await mount(notesPage)
  await reader().findByText('旧回答')
  annotate('删除这条')
  fireEvent.click(button('Q1 已批注'))
  fireEvent.change(note(), { target: { value: '' } })
  fireEvent.keyDown(note(), { key: 'Tab' })
  expect(draft()).toHaveFocus()
  expect(reader().queryByText('删除这条')).toBeNull()
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
  annotate('仍有批注')
  fireEvent.click(button('移出 甲'))
  fireEvent.click(choice('取消'))
  expect(removals).toEqual([])
  expect(reader().getByText('仍有批注')).toBeVisible()
  fireEvent.click(button('移出 甲'))
  await act(async () => { fireEvent.click(choice('仅解除')) })
  expect(screen.getByRole('tabpanel', { name: 'agent' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  await act(async () => { fireEvent.click(liveView('甲')) })
  await reader().findByText('旧回答')
  expect(reader().queryByRole('button', { name: /汇总批注/ })).toBeNull()
})

it('preserves user soft breaks without doubling Markdown breaks or changing assistant prose, code and galleries', async () => {
  stubObjectUrls()
  const text = '第一行\r\n**第二行**  \r\n第三行\n\n```text\na\nb\n```\n\n![甲](a.png)\n![乙](b.png)'
  await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...prompt, text }, { ...answer, text }], hasMore: false }))
  const user = await reader().findByRole('article', { name: '用户' })
  const assistant = reader().getByRole('article', { name: '助手' })
  expect(user.querySelectorAll('p br')).toHaveLength(2)
  expect(assistant.querySelectorAll('p br')).toHaveLength(1)
  for (const message of [user, assistant]) {
    expect(message.querySelector('p strong')).toHaveTextContent('第二行')
    expect(message.querySelector('pre')?.textContent).toBe('a\nb')
    await vi.waitFor(() => expect(message.querySelectorAll('.reader-gallery img')).toHaveLength(2))
  }
})

it('keeps repeated user pictures in place and resolves the reply again when the runtime directory changes', async () => {
  const blobs = stubObjectUrls()
  const blob = 'C:\\agent\\blobs\\' + 'a'.repeat(64)
  const question = { ...prompt, images: [{ offset: 0, src: blob }, { offset: 0, src: blob }] }
  let cwd = pi.cwd
  const { source, imageReads } = await mount(() => Response.json({ cwd, messages: [question, { ...answer, text: '![截图](image.png)' }], hasMore: false }))
  const picture = await reader().findByRole<HTMLImageElement>('img', { name: '截图' })
  const rows = reader().getAllByRole('article')
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['用户', '助手'])
  const images = within(rows[0]).getAllByRole<HTMLImageElement>('img')
  expect(images).toHaveLength(2)
  for (const image of [...images, picture]) expect(blobs.has(image.src)).toBe(true)
  expect(imageReads.filter(query => query.get('src') === blob).length).toBeGreaterThanOrEqual(2)
  expect(imageReads.find(query => query.get('src') === 'image.png')?.get('cwd')).toBe('D:/work')
  cwd = 'D:/resumed'
  await act(async () => source.emit('upsert', { session: { ...pi, cwd } }))
  const next = await reader().findByRole<HTMLImageElement>('img', { name: '截图' })
  expect(blobs.has(next.src)).toBe(true)
  expect(blobs.has(picture.src)).toBe(false)
  expect(imageReads.filter(query => query.get('src') === 'image.png').at(-1)?.get('cwd')).toBe('D:/resumed')
})

it('rejects network URLs in native image blocks without opening a network resource', async () => {
  await mount(() => Response.json({ cwd: 'D:/work', messages: [{ ...prompt, images: [{ offset: 0, src: 'https://example.org/private' }] }], hasMore: false }))
  expect(await reader().findByRole('alert')).toBeVisible()
  expect(reader().queryByRole('article')).toBeNull()
  change('仍不可投递')
  expect(button('发送')).toBeDisabled()
})

it('keeps invalid math and fenced dollar signs literal, and copies safe tab-separated cell values', async () => {
  const table = '| 名称 | 值 |\n|---|---:|\n| **测试** | =SUM(A1) |\n| 差异 | -10 |'
  const text = [table, '$\\unknownCommand{x}$', '```txt\n$x$\n```'].join('\n\n')
  const writeText = vi.fn().mockResolvedValue(undefined)
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    await mount(() => Response.json({ cwd: pi.cwd, messages: [{ ...answer, text }], hasMore: false }))
    await reader().findByRole('table')
    await act(() => vi.dynamicImportSettled())
    expect(reader().getByText('$\\unknownCommand{x}$')).toBeVisible()
    expect(reader().getByRole('article').querySelector('pre')?.textContent).toBe('$x$')
    await act(async () => { fireEvent.click(button('复制 TSV')) })
    expect(writeText).toHaveBeenLastCalledWith("名称\t值\n测试\t'=SUM(A1)\n差异\t-10")
    await act(async () => { fireEvent.click(button('复制 Markdown')) })
    expect(writeText).toHaveBeenLastCalledWith(table)
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})

it('copies a multiline code block without the Clipboard API and restores focus', async () => {
  const code = 'if (a < b) {\n  print("&");\n}'
  await mount(() => Response.json({ cwd: 'D:/work', messages: [{ ...answer, text: '```js\n' + code + '\n```' }], hasMore: false }))
  const copy = await reader().findByRole('button', { name: '复制代码' })
  const original = Object.getOwnPropertyDescriptor(document, 'execCommand')
  let clipboard = ''
  Object.defineProperty(document, 'execCommand', { configurable: true, value: (command: string) => {
    const selection = document.activeElement
    if (command !== 'copy' || !(selection instanceof HTMLTextAreaElement)) return false
    clipboard = selection.value.slice(selection.selectionStart, selection.selectionEnd)
    return true
  } })
  try {
    copy.focus()
    await act(async () => { fireEvent.click(copy) })
    expect(clipboard).toBe(code)
    expect(copy).toHaveFocus()
    expect(reader().getByText('已复制')).toBeVisible()
  } finally {
    if (original) Object.defineProperty(document, 'execCommand', original)
    else Reflect.deleteProperty(document, 'execCommand')
  }
})

it('saves the latest draft after 300 ms of inactivity and defers competing text until blur', async () => {
  const { source, snapshot } = await mount(page)
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  act(() => { draft().focus() })
  change('输入中')
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  change('本机完成')
  await act(async () => { await vi.advanceTimersByTimeAsync(299) })
  expect(snapshot.entries[0].text).toBe('')
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(snapshot.entries[0].text).toBe('本机完成')
  act(() => source.emit('viewer', {
    ...snapshot, revision: snapshot.revision + 1,
    entries: [{ ...snapshot.entries[0], text: '另一台设备', draftVersion: snapshot.entries[0].draftVersion + 1 }],
  }))
  expect(draft()).toHaveValue('本机完成')
  act(() => { draft().blur() })
  expect(draft()).toHaveValue('另一台设备')
  act(() => source.emit('viewer', snapshot))
  expect(draft()).toHaveValue('另一台设备')
})

it('can keep local changes after reconnecting to a conflicting save without overwriting unrelated answers', async () => {
  const { source, snapshot } = await mount(notesPage)
  await reader().findByText('旧回答')
  act(() => source.fail())
  change('断线编辑')
  const confirm = vi.fn().mockReturnValue(true)
  vi.stubGlobal('confirm', confirm)
  const entry = snapshot.entries[0]
  entry.text = '另一台设备'
  entry.draftVersion++
  entry.annotations = [{ messageId: answer.id, label: 'Q1', text: '其他设备的答案' }]
  snapshot.revision++
  await act(async () => source.emit('snapshot', { sessions: [pi, omp], shutdown, viewer: snapshot }))
  expect(confirm).toHaveBeenCalledOnce()
  expect(draft()).toHaveValue('断线编辑')
  expect(snapshot.entries[0].text).toBe('断线编辑')
  expect(reader().getByText('其他设备的答案')).toBeVisible()
  expect(reader().queryByText(/未同步/)).toBeNull()
})

it('coalesces selected round changes and checks once more after completion, then only on recovery and visibility', async () => {
  const { source, reads, sends, snapshot } = await mount(page)
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  const upsert = async (session: typeof pi) => act(async () => source.emit('upsert', { session }))
  await upsert({ ...omp, roundSequence: 5 })
  await upsert({ ...pi, displayName: '新名称' })
  expect(reads).toHaveLength(1)
  await upsert({ ...pi, roundSequence: 3 })
  expect(reads).toHaveLength(2)
  const done = { ...pi, roundSequence: 4, state: 'awaiting-input' }
  await upsert(done)
  expect(reads).toHaveLength(3)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(reads).toHaveLength(4)
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(reads).toHaveLength(4)
  await upsert({ ...done, state: 'working' })
  expect(reads).toHaveLength(5)
  expect(working()).toBeVisible()
  expect(draft()).not.toHaveAttribute('readonly')
  change('保留')
  expect(button('发送')).toBeDisabled()
  fireEvent.click(button('发送'))
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  expect(sends).toEqual([])
  act(() => source.fail())
  expect(working()).toBeNull()
  expect(selected()).toHaveTextContent('状态未知')
  expect(selected()).not.toHaveTextContent('工作中')
  expect(reader().getByText('状态连接已中断，仍可编辑草稿。')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  act(() => source.open())
  expect(reads).toHaveLength(5)
  await act(async () => source.emit('snapshot', { sessions: [{ ...done, state: 'working' }, omp], shutdown, viewer: snapshot }))
  expect(working()).toBeVisible()
  expect(button('发送')).toBeDisabled()
  expect(reads).toHaveLength(6)
  expect(snapshot.entries[0].text).toBe('保留')
  await act(async () => { fireEvent(document, new Event('visibilitychange')) })
  expect(reads).toHaveLength(7)
  await upsert({ ...pi, online: false })
  expect(reads).toHaveLength(8)
  expect(selected()).toHaveTextContent('未接入')
  expect(selected()).not.toHaveTextContent('工作中')
  expect(working()).toBeNull()
  expect(reader().getByText('会话已离线，仍可编辑草稿。')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  await act(async () => source.emit('remove', pi))
  expect(reads).toHaveLength(9)
  expect(reader().getByText('旧回答')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  expect(selected()).toHaveTextContent('未接入')
  await upsert({ ...pi, deliverable: false })
  expect(selected()).toHaveTextContent('工作中')
  expect(reader().getByText('此会话当前不可投递，仍可编辑草稿。')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  expect(sends).toEqual([])
  await upsert(done)
  expect(working()).toBeNull()
  expect(sends).toEqual([])
  expect(button('发送')).toBeEnabled()
  expect(draft()).toHaveValue('保留')
  expect(reads.every(value => value.includes('harness=pi&sessionId=same'))).toBe(true)
})

it('cancels old reads and keeps drafts and delayed receipts with their own Session through drawer switches', async () => {
  vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const pending = Promise.withResolvers<'submitted'>()
  const slow = Promise.withResolvers<Response>()
  let old: AbortSignal | undefined
  const { source, sends } = await mount((query, signal) => {
    if (query.get('harness') === 'omp') return Response.json({ cwd: 'D:/work', messages: [{ ...answer, text: '乙的对话' }], hasMore: false })
    if (query.has('from') && !old) { old = signal; return slow.promise }
    return page()
  }, { send: () => pending.promise, initial: '乙' })
  await reader().findByText('乙的对话')
  act(() => source.emit('upsert', { session: { ...pi, state: 'awaiting-input' } }))
  clickMainTab(fireEvent, 'agent')
  await act(async () => { fireEvent.click(liveView('甲')) })
  await reader().findByText('旧回答')
  change('  \n ')
  expect(button('发送')).toBeDisabled()
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  const submitted = '  保留空格\n第二行  '
  change(submitted)
  fireEvent.keyDown(draft(), { key: 'Enter' })
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true, isComposing: true })
  expect(sends).toEqual([])
  await act(async () => { fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true }) })
  expect(button('发送')).toBeDisabled()
  expect(sends).toEqual([{ harness: 'pi', sessionId: 'same', text: submitted }])
  change('下一条')
  await act(async () => { fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true }) })
  expect(sends).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
  fireEvent.click(list().getByText('乙'))
  await reader().findByText('乙的对话')
  expect(old?.aborted).toBe(true)
  expect(reader().queryByRole('navigation')).toBeNull()
  expect(draft()).toHaveValue('')
  change('乙的草稿')
  await act(async () => { pending.resolve('submitted'); slow.resolve(page()) })
  expect(reader().queryByText('旧回答')).toBeNull()
  expect(reader().queryByText(/已提交/)).toBeNull()
  expect(draft()).toHaveValue('乙的草稿')
  fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
  fireEvent.click(list().getByText('甲'))
  expect(await reader().findByText('旧回答')).toBeVisible()
  expect(draft()).toHaveValue('下一条')
  expect(reader().getByText(/已提交/)).toBeVisible()
  expect(reader().getAllByRole('article')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '切换会话' }))
  fireEvent.click(button('关闭会话列表'))
  expect(draft()).toHaveValue('下一条')
})

it('does not replace verified text with a superseded failure or refresh a Session after leaving it', async () => {
  const stale = Promise.withResolvers<Response>()
  let hold = false
  const { source, reads } = await mount(() => hold ? stale.promise : page())
  await reader().findByText('旧回答')
  change('当前草稿')
  vi.useFakeTimers()
  hold = true
  fireEvent.click(button('刷新'))
  hold = false
  await act(async () => source.emit('upsert', { session: { ...pi, state: 'awaiting-input' } }))
  await act(async () => { stale.resolve(Response.json({ code: 'identity', message: '原生身份冲突。' }, { status: 409 })) })
  expect(reader().queryByRole('alert')).toBeNull()
  expect(button('发送')).toBeEnabled()
  clickMainTab(fireEvent, 'agent')
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(reads).toHaveLength(3)
})

it('distinguishes empty history from failed verification and revokes sending after a later failure', async () => {
  const error = (message: string) => Response.json({ code: 'branch', message }, { status: 409 })
  const responses = [error('原生会话尚未落盘。'), Response.json({ cwd: 'D:/work', messages: [], hasMore: false }), error('原生会话父链断裂。'), Response.json({ cwd: 'D:/work', messages: [{ role: 'tool' }], hasMore: false }), page()]
  const { sends } = await mount(() => responses.shift()!, { initial: '乙' })
  expect(await reader().findByText('原生会话尚未落盘。')).toBeVisible()
  expect(selected()).toHaveTextContent('乙')
  expect(button('移出 乙')).toBeEnabled()
  expect(button('发送')).toBeDisabled()
  fireEvent.click(button('刷新'))
  expect(await reader().findByText(/暂无对话消息/)).toBeVisible()
  change('保留')
  expect(button('发送')).toBeEnabled()
  fireEvent.click(button('刷新'))
  expect(await reader().findByText('原生会话父链断裂。')).toBeVisible()
  expect(reader().queryByText(/暂无对话消息/)).toBeNull()
  expect(reader().getByText('未能核验对话，暂不能发送。')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  fireEvent.keyDown(draft(), { key: 'Enter', ctrlKey: true })
  expect(sends).toEqual([])
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(button('发送')).toBeDisabled()
  expect(reader().getByRole('alert')).toBeVisible()
  fireEvent.click(button('刷新'))
  await reader().findByText('旧回答')
  expect(draft()).toHaveValue('保留')
  expect(button('发送')).toBeEnabled()
})

it.each(['desktop', 'mobile'])('clears only confirmed submissions, never inserts a reply or retries on an ambiguous receipt (%s)', async layout => {
  const mobile = layout === 'mobile'
  if (mobile) vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const results = ['rejected', 'unavailable', 'unknown', Response.json({ accepted: true }),
    Response.json({ epoch: 'test', revision: 100, entries: [
      { ...omp, id: 'view-1', text: '', draftVersion: 2, annotations: [], receipt: 'submitted' },
    ] }, { status: 503 }), Response.error(), 'submitted'] as const
  let next = 0
  const { sends } = await mount(page, { initial: '乙', send: () => results[next++] })
  await reader().findByText('旧回答')
  change('确认前\n保留')
  for (const expected of [/未提交/, /未提交/, /先核对对话/, /先核对对话/, /先核对对话/, /先核对对话/]) {
    await act(async () => { fireEvent.click(button('发送')) })
    expect(reader().getByText(expected)).toBeVisible()
    expect(draft()).toHaveValue('确认前\n保留')
    if (mobile) fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    const controls = mobile ? within(screen.getByRole('dialog', { name: '更多操作' })) : reader()
    await act(async () => { fireEvent.click(controls.getByRole('button', { name: '刷新' })) })
  }
  expect(sends).toHaveLength(6)
  await act(async () => { fireEvent.click(button('发送')) })
  if (!mobile) expect(await reader().findByText(/已提交/)).toBeVisible()
  expect(draft()).toHaveValue('')
  expect(reader().getAllByRole('article')).toHaveLength(2)
  expect(sends).toHaveLength(7)
})

it('keeps questions after an unclosed SVG fence annotatable without changing the original message or loading external images', async () => {
  const svg = '<svg viewBox="0 0 20 20"><circle r="5"/><image href="https://example.org/inside.png"/></svg>'
  const source = [svg, 'Q18：保留图示吗？', '### Q19 - 调整布局吗？', 'Q20：需要图例吗？',
    'Q21：是否发布？', '![附图](https://example.org/after.png)'].join('\n\n')
  const text = '```svg\n' + source
  const messages = [{ ...prompt, text }, { ...answer, text }]
  await mount(() => Response.json({ cwd: pi.cwd, messages, hasMore: false }))
  const assistant = within(await reader().findByRole('article', { name: '助手' }))
  const input = reader().getByRole('article', { name: '用户' })
  expect(input.querySelector('pre')?.textContent).toBe(source)
  expect(within(input).queryByText(/未闭合/)).toBeNull()
  const preview = assistant.getByTitle<HTMLIFrameElement>('SVG 预览')
  expect(preview).toHaveAttribute('sandbox', '')
  expect(preview.srcdoc).not.toContain('example.org')
  expect(assistant.queryByRole('img')).toBeNull()
  expect(assistant.getByRole('button', { name: /加载图片.*example.org/ })).toBeVisible()
  for (const label of ['Q18', 'Q19', 'Q20', 'Q21']) {
    expect(assistant.getByRole('button', { name: `${label} 批注` })).toBeVisible()
  }
  annotate('需要图例', button('Q20 批注'))
  expect(assistant.getByText('需要图例')).toAppearBefore(button('Q21 批注'))

  const writeText = vi.fn().mockResolvedValue(undefined)
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    await act(async () => { fireEvent.click(assistant.getByRole('button', { name: '复制源码' })) })
    expect(writeText).toHaveBeenLastCalledWith(svg)
    await act(async () => { fireEvent.click(assistant.getByRole('button', { name: '复制' })) })
    expect(writeText).toHaveBeenLastCalledWith(text)
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
  fireEvent.click(assistant.getByRole('button', { name: '原文' }))
  expect(assistant.getByText(text, { selector: 'pre', normalizer: value => value })).toBeVisible()
})
