/// <reference lib="es2024.promise" />
import { act, render, screen, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dockRegistry } from '../support/dockRegistry'

import App from '../../src/app/App'
import { clickMainTab } from '../support/navigation'
import { announceGroupChange } from '../../src/app/entityGroups'
import { AgentLaunchDialog } from '../../src/agents/AgentLaunchDialog'
import { previewAgent, type NativeSessionRecord } from '../../src/controllers/agentController'
import type { Task, TaskOptions } from '../../src/controllers/taskController'
import { pickLaunchOption, showLaunchOptions } from '../support/agentLaunch'
import { FakeSessionEventSource, resetFakeEventSources } from '../support/fakeSessionEventSource'
import { fakeViewer } from '../support/fakeViewer'

vi.mock('../../src/security/eventStream', () => ({ openEventStream: (url: string) => new FakeSessionEventSource(url) }))

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

type RecordedCall = { url: string; method: string; body: string | null }

function mockFetch(
  reply: (url: string, method: string, body: string | null) => Promise<Response> | Response,
  loadBehaviors: () => Promise<Response> | Response = () => jsonResponse(200, { behaviors: [] }),
  activeAgents: readonly unknown[] = [],
) {
  const calls: RecordedCall[] = []
  const viewer = fakeViewer()
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/task-backgrounds' && method === 'GET') return jsonResponse(200, { backgrounds: [], issues: [] })
    const body = typeof init?.body === 'string' ? init.body : null
    calls.push({ url, method, body })
    const response = viewer.fetch(input, init)
    if (response) return response
    if (url === '/api/agents/console' && method === 'GET') return jsonResponse(200, { agents: activeAgents })
    if (url.startsWith('/api/sessions/conversation?')) return jsonResponse(200, { cwd: PREVIEW.dock, messages: [], hasMore: false })
    return url === '/api/scheduler/behaviors' ? loadBehaviors() : reply(url, method, body)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

const TASK: Task = {
  id: 'tpl-1', name: '审查', harness: 'omp', taskType: 'normal',
  model: 'default', thinking: 'default', skill: null, prompt: '',
}

const PREVIEW = {
  agentNo: 'a7f3c2',
  taskName: TASK.name,
  dockName: 'alpha',
  name: '[审查] alpha · a7f3c2',
  dock: 'C:\\work\\alpha',
  taskId: 'tpl-1',
  harness: 'omp',
}

function launch(stage: string, extra: Record<string, unknown> = {}) {
  return {
    launchId: 'bc-1',
    name: PREVIEW.name,
    dock: PREVIEW.dock,
    taskId: 'tpl-1',
    stage,
    inputSubmitted: stage === 'succeeded',
    ...(stage === 'succeeded' || extra.canResend ? { session: { harness: 'omp', sessionId: 'native-session' } } : {}),
    ...extra,
  }
}

async function expectViewerSession(harness: 'pi' | 'omp', name = PREVIEW.name) {
  const viewer = await screen.findByRole('tabpanel', { name: 'viewer' })
  expect(screen.queryByTestId('agent-launch-dialog')).toBeNull()
  const heading = await within(viewer).findByRole('heading', { level: 1 })
  expect(heading.textContent).toBe(name)
  const reader = viewer.querySelector('.session-reader')
  expect(reader).toHaveAttribute('data-harness', harness)
  expect(reader).toHaveAttribute('data-session-id', 'native-session')
  const list = within(within(viewer).getByRole('navigation', { name: '会话列表' }))
  expect(list.getByRole('button', { current: 'page' })).toHaveTextContent(name, { normalizeWhitespace: false })
  return list
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetFakeEventSources()
})

it.each([
  ['旧字段', { ...PREVIEW, agentNo: undefined, agentId: PREVIEW.agentNo }],
  ['大写十六进制', { ...PREVIEW, agentNo: 'A7F3C2' }],
])('拒绝使用%s的 Agent 预览响应', async (_label, body) => {
  mockFetch(() => jsonResponse(200, body))
  expect(await previewAgent({ dock: 'test/alpha', taskId: TASK.id })).toEqual({ kind: 'unreachable' })
})

function dockOverview(...paths: string[]) {
  return jsonResponse(200, { docks: paths.map(path => ({ path, repository: false, conflict: false })) })
}

async function openDialog(user: UserEvent, rowIndex = 1) {
  await clickMainTab(user, 'dock')
  const list = await screen.findByTestId('dock-list')
  const rows = within(list).getAllByTestId('dock-item')
  await user.click(within(rows[rowIndex]).getByTestId('dock-launch-agent'))
  return screen.getByTestId('agent-launch-dialog')
}

function mockNativeLaunch(reply: Parameters<typeof mockFetch>[0]) {
  return mockFetch((url, method, body) => {
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/docks/overview?offset=0') return dockOverview(PREVIEW.dock)
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [{ ...TASK, defaultDock: 'test/alpha' }], options: RERUN_OPTIONS })
    if (url === '/api/agents/preview') return jsonResponse(200, { ...PREVIEW, harness: JSON.parse(body!).harness })
    return reply(url, method, body)
  })
}

function mockLaunchFailure(failed: Record<string, unknown>, resend?: () => Response | Promise<Response>) {
  return mockNativeLaunch((url, method) => {
    if (resend && url === '/api/agents/bc-1/resend' && method === 'POST') return resend()
    if (url === '/api/agents' && method === 'POST') return jsonResponse(202, launch('starting'))
    if (url === '/api/agents/bc-1' && method === 'GET') return jsonResponse(200, failed)
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  })
}

it('手机软键盘临时展开补充说明，完成不发起，手动专注不随键盘退出', async () => {
  const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 })
  vi.stubGlobal('innerHeight', 844)
  vi.stubGlobal('visualViewport', viewport)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  const { calls } = mockLaunchFailure(launch('failed'))
  const user = userEvent.setup()
  render(<AgentLaunchDialog dock="test/alpha" onClose={vi.fn()} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '补充说明' })
  await user.type(field, '保留这段草稿')
  field.setSelectionRange(2, 4)
  const manual = () => screen.getByRole('button', { name: '专注编辑' })
  const done = () => screen.getByRole('button', { name: '完成' })
  vi.useFakeTimers()
  function resize(height: number, scale = 1) {
    act(() => {
      Object.assign(viewport, { height, scale })
      viewport.dispatchEvent(new Event('resize'))
      vi.advanceTimersToNextFrame()
    })
  }
  try {
    // Focus alone, browser chrome and pinch zoom are not a keyboard.
    expect(manual()).toBeInTheDocument()
    resize(780)
    resize(390, 2)
    expect(manual()).toBeInTheDocument()
    resize(350)
    expect(done()).toBeInTheDocument()
    expect(field).toHaveFocus()
    resize(844)
    expect(manual()).toBeInTheDocument()
    expect(field).toHaveFocus()
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 4])
    resize(320)
    act(() => done().click())
    expect(field).not.toHaveFocus()
    expect(manual()).toBeInTheDocument()
    resize(844)
    act(() => manual().click())
    resize(340)
    resize(844)
    const exit = screen.getByRole('button', { name: '退出专注编辑' })
    act(() => exit.click())
    expect(manual()).toBeInTheDocument()
    expect(field).toHaveValue('保留这段草稿')
    expect(calls.some(call => call.url === '/api/agents')).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

async function submitLaunch(user: UserEvent) {
  const dialog = await openDialog(user, 0)
  await vi.waitFor(() =>
    expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name),
  )
  await user.click(within(dialog).getByTestId('agent-launch-submit'))
  return dialog
}

it('console:launch selects each new initialized Agent and keeps failed attempts out of the tabs', async () => {
  // S1 / P3, P5, P10: even identically named launches have distinct IDs; pending or failed initialization is not a tab.
  const user = userEvent.setup()
  const preset = { ...TASK, id: 'pi-durable-test', name: 'pi-durable-test', harness: 'pi-durable',
    defaultDock: 'test/alpha', model: 'pi-model', thinking: 'high', prompt: '固定指示' }
  let pending = Promise.withResolvers<Response>()
  const activeAgents: unknown[] = []
  const answer = (status: number, body: unknown) => {
    if (status === 201) activeAgents.push(body)
    pending.resolve(jsonResponse(status, body))
    pending = Promise.withResolvers<Response>()
  }
  const { calls } = mockFetch((url, method) => {
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [preset], options: {
      harnesses: ['pi', 'pi-durable'], models: ['pi-model'], thinking: { 'pi-durable': { 'pi-model': ['high'] } }, skills: ['teach'], suites: [],
    } })
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
    if (url === '/api/agents/preview') return jsonResponse(200, {
      ...PREVIEW, harness: 'pi-durable', dockName: 'alpha', taskId: 'pi-durable-test', taskName: 'pi-durable-test',
      name: 'Agent · a7f3c2',
    })
    if (url === '/api/agents/console' && method === 'POST') return pending.promise
    if (url.startsWith('/api/agents/history')) return jsonResponse(200, { sessions: [], page: 1, pageSize: 50, total: 0, totalPages: 1 })
    return jsonResponse(404, {})
  }, undefined, activeAgents)
  render(<App />)
  await clickMainTab(user, 'task')
  await user.click(await screen.findByTestId('task-launch-agent'))
  const submit = async () => {
    await vi.waitFor(() => expect(screen.getByTestId('agent-name-preview')).toHaveTextContent('Agent · a7f3c2'))
    await user.click(screen.getByTestId('agent-launch-submit'))
  }
  const name = 'Agent · 配对'
  await user.type(screen.getByRole('textbox', { name: '快捷标题' }), '  配对  ')
  await vi.waitFor(() => expect(screen.getByTestId('agent-name-preview')).toHaveTextContent(name))
  await user.click(screen.getByTestId('agent-launch-submit'))
  expect(screen.getByRole('tab', { name: 'task' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument()
  const first = calls.find(call => call.url === '/api/agents/console' && call.method === 'POST')!
  expect(JSON.parse(first.body!)).toMatchObject({ dockId: 'test/alpha', quickTitle: '配对', expectedName: name, input: '' })
  await act(() => answer(201, { agentId: 'first', runId: 'run-first', name, status: 'ready', conversationId: 1 }))
  expect(screen.getByRole('tab', { name: 'console' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('button', { name: '发起 Agent' }))
  const second = within(screen.getByRole('dialog', { name: /发起 Agent/ }))
  const send = second.getByRole('radio', { name: '启动并发送' })
  const only = second.getByRole('radio', { name: '仅启动' })
  expect(send).toBeChecked()
  expect(only).not.toBeChecked()
  const title = second.getByRole('textbox', { name: '快捷标题' })
  expect(title).toHaveValue('')
  await user.type(title, '配对')
  const prompt = await second.findByText('Task prompt', { selector: 'summary' })
  expect(second.getByText('固定指示')).not.toBeVisible()
  await user.click(prompt)
  expect(second.getByText('固定指示', { selector: 'pre' })).toBeVisible()
  expect(second.queryByRole('textbox', { name: 'Task prompt' })).toBeNull()
  await user.type(second.getByTestId('agent-input'), '不应发送的草稿')
  await user.click(only)
  expect(only).toBeChecked()
  expect(send).not.toBeChecked()
  expect(second.queryByText('Task prompt')).not.toBeInTheDocument()
  expect(second.queryByTestId('agent-input')).not.toBeInTheDocument()
  await user.click(send)
  await user.click(second.getByText('Task prompt'))
  expect(second.getByText('固定指示')).toBeVisible()
  expect(second.getByTestId('agent-input')).toHaveValue('不应发送的草稿')
  await user.click(only)
  expect(title).toHaveValue('配对')
  const start = second.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(start).toBeEnabled())
  await user.click(start)
  const request = JSON.parse(calls.filter(call => call.url === '/api/agents/console' && call.method === 'POST').at(-1)!.body!)
  expect(request).toMatchObject({ sendInitialMessage: false, input: '', model: 'pi-model', thinking: 'high', quickTitle: '配对', expectedName: name })
  expect(request).not.toHaveProperty('prompt')
  expect(second.getByRole('progressbar', { name: '发起进度' })).not.toHaveAttribute('value')
  await act(() => answer(201, { agentId: 'second', runId: 'run-second', name, status: 'ready', conversationId: 1 }))
  const tabs = within(screen.getByRole('tablist', { name: 'Console Agents' })).getAllByRole('tab')
  expect(tabs).toHaveLength(2)
  expect(tabs[0]).toHaveAttribute('aria-selected', 'false')
  expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('button', { name: '发起 Agent' }))
  await submit()
  await act(() => answer(502, { status: 'failed', failure: { code: 'initialization-timeout', message: '未在时限内确认 pi-durable 对话就绪。' } }))
  const dialog = within(screen.getByTestId('agent-launch-dialog'))
  expect(await dialog.findByRole('alert')).toHaveTextContent('未在时限内确认 pi-durable 对话就绪。')
  expect(dialog.queryByRole('progressbar')).toBeNull()
  expect(within(screen.getByRole('tablist', { name: 'Console Agents' })).getAllByRole('tab')).toHaveLength(2)

  // A reply for a dismissed launch must not discard the next draft or navigate away from it.
  await submit()
  await user.click(dialog.getByRole('button', { name: '关闭' }))
  await user.click(screen.getByRole('button', { name: '发起 Agent' }))
  const draft = screen.getByTestId('agent-input')
  await user.type(draft, '新草稿')
  await act(() => answer(201, { agentId: 'late', runId: 'run-late', name: '迟到结果', status: 'ready', conversationId: 1 }))
  expect(draft).toBeVisible()
  expect(draft).toHaveValue('新草稿')
  expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
  expect(calls.filter(call => call.url === '/api/agents/console' && call.method === 'POST')).toHaveLength(4)
})

it('console:launch uses the latest Task default when docks arrive after selection', async () => {
  const user = userEvent.setup()
  const docks = Promise.withResolvers<Response>()
  const preset = { ...TASK, harness: 'pi-durable', defaultDock: 'test/beta', model: 'pi-model', thinking: 'medium' }
  const { calls } = mockFetch(url => {
    if (url === '/api/docks') return docks.promise
    if (url === '/api/tasks') return jsonResponse(200, {
      tasks: [preset, { ...preset, id: 'second', name: 'Second', defaultDock: 'test/alpha' }],
      options: { harnesses: ['pi-durable'], models: ['pi-model'], thinking: { 'pi-durable': { 'pi-model': ['medium'] } }, skills: [], suites: [] },
    })
    if (url === '/api/agents/preview') return jsonResponse(200, { ...PREVIEW, harness: 'pi-durable', taskId: 'second', taskName: 'Second', name: 'Agent · a7f3c2' })
    return jsonResponse(404, {})
  })
  render(<AgentLaunchDialog consoleOnly useTaskDefaultDock onConsoleLaunched={vi.fn()} onClose={vi.fn()} />)
  await pickLaunchOption(user, screen.getByTestId('task'), 'second')
  await act(async () => docks.resolve(jsonResponse(200, dockRegistry([
    { id: 'test/beta', path: 'C:\\work\\beta' }, { id: 'test/alpha', path: PREVIEW.dock },
  ]))))
  expect(screen.getByTestId('agent-dock')).toHaveValue('test/alpha')
  expect(screen.getByTestId('agent-launch-submit')).toBeEnabled()
  expect(calls.filter(call => call.url === '/api/agents/preview').map(call => JSON.parse(call.body!)))
    .toMatchObject([{ taskId: 'second', dock: 'test/alpha' }])
})

it('console:auth_errors displays a failed startup in the launch alert, not as an unknown result', async () => {
  // S1: a definitive HTTP failure must not read like a lost response; exercise
  // the existing launch form and its real HTTP consumer at their network seam.
  const user = userEvent.setup()
  const preset = { ...TASK, harness: 'pi-durable', defaultDock: 'test/alpha', model: 'pi-model', thinking: 'medium' }
  let configured = false
  const { calls } = mockFetch((url, method) => {
    if (url === '/api/model-login') {
      if (method === 'POST') {
        configured = true
        return jsonResponse(200, { status: 'done' })
      }
      return jsonResponse(200, { mode: 'managed', pendingMode: null, local: true, canSwitch: true, authFile: 'owned/auth.json', problem: null,
        providers: [
          { id: 'other', name: 'Other', apiKey: true, credential: 'api_key', models: [] },
          { id: 'fixture', name: 'Fixture', apiKey: true, credential: configured ? 'api_key' : null, models: ['physical'] },
        ] })
    }
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [preset], options: {
      harnesses: ['pi-durable'], models: ['pi-model'], thinking: { 'pi-durable': { 'pi-model': ['medium'] } }, skills: [], suites: [],
    } })
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/agents/preview') return jsonResponse(200, { ...PREVIEW, harness: 'pi-durable', name: 'Agent · a7f3c2' })
    if (url === '/api/agents/console' && method === 'POST') return jsonResponse(502, {
      agentId: 'owned-agent', runId: 'owned-run', status: 'failed', model: 'fixture/physical',
      failure: { code: 'auth-missing', message: '凭据文件中没有所选模型服务商的凭据。' },
    })
    return jsonResponse(404, {})
  })

  render(<App />)
  await clickMainTab(user, 'task')
  await user.click(await screen.findByTestId('task-launch-agent'))
  const dialog = within(screen.getByTestId('agent-launch-dialog'))
  await vi.waitFor(() => expect(dialog.getByTestId('agent-name-preview')).toHaveTextContent('Agent · a7f3c2'))
  await user.click(dialog.getByTestId('agent-launch-submit'))
  expect(await dialog.findByTestId('agent-request-error')).toHaveTextContent('凭据文件中没有所选模型服务商的凭据。')
  expect(screen.getByRole('tab', { name: 'task' })).toHaveAttribute('aria-selected', 'true')
  expect(dialog.getByTestId('agent-request-error')).toHaveTextContent('服务商：fixture')
  await user.click(dialog.getByRole('button', { name: '前往 Login' }))
  expect(screen.queryByTestId('agent-launch-dialog')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Login' })).toBeVisible()
  expect(await screen.findByRole('button', { name: 'Fixture（fixture）', pressed: true })).toBeVisible()
  await user.type(screen.getByLabelText('API Key'), 'owned-key')
  await user.click(screen.getByRole('button', { name: '保存 API Key' }))
  expect(await screen.findByText('fixture 已配置。尚未测试连接。')).toBeVisible()
  await clickMainTab(user, 'task')
  expect(calls.filter(call => call.url === '/api/agents/console' && call.method === 'POST')).toHaveLength(1)
})

const RERUN_OPTIONS: TaskOptions = {
  harnesses: ['omp', 'pi'],
  models: ['default', 'pi-model'],
  thinking: { omp: { default: [] }, pi: { default: [], 'pi-model': ['minimal', 'high'] } },
  skills: ['teach'],
}

const CUTOVER_OPTIONS: TaskOptions = {
  harnesses: ['omp', 'pi', 'pi-durable'], models: ['default', 'shared', 'other'], skills: ['teach'],
  thinking: {
    omp: { default: [], shared: ['low', 'high'], other: ['low'] },
    pi: { default: [], shared: ['low', 'high'], other: ['low'] },
    'pi-durable': { shared: ['low', 'high'], other: ['low'] },
  },
  cutover: { enabled: true, model: 'shared', thinking: 'high' },
}

it.each(['normal', 'chief'] as const)('Cutover allows one-off pi-durable %s choices without changing the Task', async taskType => {
  const user = userEvent.setup()
  const preset = { ...TASK, id: 'durable-chief-bot', harness: 'pi-durable', taskType, model: 'shared', thinking: 'default' }
  const { calls } = mockFetch((url, method) => {
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [preset], options: CUTOVER_OPTIONS })
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/agents/preview') return jsonResponse(200, { ...PREVIEW, taskId: preset.id, harness: 'pi-durable' })
    if (url === '/api/agents/console' && method === 'POST') return jsonResponse(201, {
      agentId: 'durable', runId: 'run', name: PREVIEW.name, status: 'ready', conversationId: 1,
    })
    return jsonResponse(404, {})
  })
  render(<AgentLaunchDialog dock="test/alpha" chief={taskType === 'chief'} consoleOnly onConsoleLaunched={vi.fn()} onClose={vi.fn()} />)
  expect(await screen.findByText(/来自 Cutover/)).toBeVisible()
  await showLaunchOptions(user)
  expect(screen.getByLabelText('model')).toHaveValue('shared')
  expect(screen.getByLabelText('thinking')).toHaveValue('high')
  await user.selectOptions(screen.getByLabelText('model'), 'other')
  await user.selectOptions(screen.getByLabelText('thinking'), 'low')
  await user.click(screen.getByTestId('agent-launch-submit'))
  const body = JSON.parse(calls.find(call => call.url === '/api/agents/console' && call.method === 'POST')!.body!)
  expect(body).toMatchObject({ taskId: preset.id, model: 'other', thinking: 'low' })
  expect(body.purpose).toBe(taskType === 'chief' ? 'chief' : undefined)
  expect(calls.filter(call => call.url === '/api/tasks' && call.method !== 'GET')).toEqual([])
})

describe('chief 委派 Task 型 Behavior', () => {
  function openReview(baseOptions = RERUN_OPTIONS) {
    const task: Task = { ...TASK, prompt: '固定检查范围', suite: 'audit', defaultDock: 'test/other' }
    const options: TaskOptions = {
      ...baseOptions, harnesses: ['omp', 'pi', 'pi-durable'],
      suites: [
        { suiteType: 'feature', id: 'audit', name: '检查', harness: 'omp', skills: [], extensions: [] },
        { suiteType: 'feature', id: 'report', name: '报告', harness: 'pi', skills: [], extensions: [], prompts: [], codemode: 'on' },
      ],
    }
    const catalog = { tasks: [task, { ...TASK, id: 'other' }], options }
    const { calls } = mockFetch(url => {
      if (url === '/api/tasks') return jsonResponse(200, catalog)
      if (url === '/api/docks') return jsonResponse(200, dockRegistry([
        { id: 'test/alpha', path: 'C:/alpha' }, { id: 'test/other', path: 'D:/other' },
      ]))
      if (url.startsWith('/api/docks/entries?')) return jsonResponse(200, {
        dock: 'D:/other', path: '', entries: [{ name: 'data.txt', path: 'data.txt', kind: 'file', size: 20 }],
      })
      return jsonResponse(404, {})
    })
    const review = {
      delegation: {
        kind: 'task' as const, taskId: task.id, taskName: task.name, behaviorId: 'audit-behavior', behaviorName: '审查员',
        dockId: 'test/alpha', dockSource: 'chief' as const, cwd: 'C:/alpha', userInput: '检查变更',
        materials: [{ id: 'brief', dockId: 'test/alpha', path: 'brief.txt' }],
        files: [{ id: 'brief', dockId: 'test/alpha', path: 'C:/alpha/brief.txt' }], outputRule: [{ id: 'summary' }],
      },
      busy: false, error: null, onApprove: vi.fn(), onReject: vi.fn(), onDismiss: vi.fn(),
    }
    const dialog = (active: boolean, error: string | null = null) => <AgentLaunchDialog active={active}
      review={{ ...review, error }} onClose={review.onDismiss} />
    const { rerender } = render(dialog(true))
    return { task, catalog, calls, review, update: (active: boolean, error?: string) => rerender(dialog(active, error)) }
  }

  it('Cutover 仅在其他 harness 失效也须显式改选，委派批准仍核对原 Task', async () => {
    const user = userEvent.setup()
    const { review } = openReview({
      ...CUTOVER_OPTIONS,
      thinking: { ...CUTOVER_OPTIONS.thinking, pi: { default: [], shared: ['low'] } },
      cutover: { enabled: true, model: 'shared', thinking: 'high', error: 'Pi 不支持 high' },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Pi 不支持 high')
    const approve = screen.getByRole('button', { name: '确认发起' })
    const thinking = screen.getByLabelText('thinking')
    expect(thinking).toBeVisible()
    expect(thinking).toHaveValue('high')
    await user.selectOptions(screen.getByLabelText('初始 Skill'), 'teach')
    expect(approve).toBeDisabled()
    expect(screen.getByRole('button', { name: '派发并自动完成' })).toBeDisabled()
    await user.selectOptions(thinking, 'low')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(approve)
    expect(review.onApprove).toHaveBeenCalledWith(expect.objectContaining({
      expectedTask: expect.objectContaining({ model: 'default', thinking: 'default', skill: null }),
      model: 'shared', thinking: 'low', skill: 'teach',
    }))
  })

  it('只批准选定的普通 Task，传递编辑后的发起选项、绝对路径材料和交付要求，不直接启动 Agent', async () => {
    const user = userEvent.setup()
    const { task, calls, review } = openReview()
    const approve = screen.getByRole('button', { name: '确认发起' })
    await vi.waitFor(() => expect(approve).toBeEnabled())
    expect(screen.queryByRole('combobox', { name: 'Task' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Dock' })).toHaveValue('test/alpha')
    await user.click(screen.getByText('Task prompt'))
    expect(screen.getByText('固定检查范围')).toBeVisible()
    await pickLaunchOption(user, screen.getByRole('combobox', { name: 'Dock' }), 'test/other')
    await user.type(screen.getByLabelText('快捷标题'), '核验')
    await user.type(screen.getByLabelText('本次要求'), ' 并报告')
    await showLaunchOptions(user)
    const harness = screen.getByLabelText('harness')
    expect(within(harness).queryByRole('option', { name: 'pi-durable' })).not.toBeInTheDocument()
    await user.selectOptions(harness, 'pi')
    expect(approve).toBeDisabled()
    await user.selectOptions(screen.getByLabelText('Suite'), 'report')
    await user.selectOptions(screen.getByLabelText('model'), 'pi-model')
    await user.selectOptions(screen.getByLabelText('thinking'), 'high')
    await user.selectOptions(screen.getByLabelText('初始 Skill'), 'teach')
    await user.click(screen.getByText('Skill 参数'))
    await user.type(screen.getByLabelText('Skill 参数'), 'part 1')
    const first = screen.getByLabelText('绝对路径 1')
    expect(first).toHaveValue('C:/alpha/brief.txt')
    await user.clear(first)
    await user.type(first, 'relative.txt')
    expect(approve).toBeDisabled()
    await user.clear(first)
    await user.type(first, 'E:/outside/brief.txt')
    await user.click(screen.getByText('添加材料'))
    await user.type(screen.getByLabelText('材料名称 2'), 'brief')
    await user.click(screen.getAllByRole('button', { name: '选择文件 brief' })[1])
    await user.click(await screen.findByRole('button', { name: 'data.txt' }))
    expect(approve).toBeDisabled()
    await user.clear(screen.getByLabelText('材料名称 2'))
    await user.type(screen.getByLabelText('材料名称 2'), 'data')
    await user.click(screen.getByText('添加交付'))
    await user.type(screen.getByLabelText('交付名称 2'), 'summary')
    expect(approve).toBeDisabled()
    await user.type(screen.getByLabelText('交付名称 2'), '-final')
    await user.click(screen.getByRole('button', { name: '移除交付 1' }))
    await user.click(approve)
    expect(review.onApprove).toHaveBeenCalledWith({
      kind: 'task', taskId: task.id, expectedTask: task, dock: 'test/other', userInput: '检查变更 并报告', quickTitle: '核验',
      harness: 'pi', suite: 'report', model: 'pi-model', thinking: 'high', skill: 'teach', skillArgs: 'part 1',
      fileInputs: [{ id: 'brief', path: 'E:/outside/brief.txt' }, { id: 'data', path: 'D:/other/data.txt' }],
      outputRule: [{ id: 'summary-final' }],
    })
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
  })

  it('暂时关闭和 Task 变化均保留草稿，重新确认使用最新 Task，恢复时取原始委派', async () => {
    const user = userEvent.setup()
    const { task, catalog, review, update } = openReview()
    await showLaunchOptions(user)
    await user.selectOptions(screen.getByLabelText('初始 Skill'), 'teach')
    await user.click(screen.getByRole('button', { name: '移除材料 1' }))
    await user.type(screen.getByLabelText('本次要求'), ' 与文档')
    await user.click(screen.getByRole('button', { name: '关闭' }))
    expect(review.onDismiss).toHaveBeenCalledOnce()
    update(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    update(true)
    const approve = screen.getByRole('button', { name: '确认发起' })
    await vi.waitFor(() => expect(approve).toBeEnabled())
    await user.click(approve)
    const changed = { ...task, prompt: '改为检查文档' }
    catalog.tasks[0] = changed
    update(true, '委派预览已变化')
    expect(await screen.findByText(/Task 已变化/)).toBeVisible()
    await user.click(screen.getByText('Task prompt'))
    expect(screen.getByText('改为检查文档')).toBeVisible()
    expect(review.onApprove).toHaveBeenCalledOnce()
    await user.click(approve)
    expect(review.onApprove).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedTask: changed, userInput: '检查变更 与文档', skill: 'teach', fileInputs: [],
    }))
    await user.click(screen.getByText(/恢复原始委派/))
    await user.click(approve)
    expect(review.onApprove).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedTask: changed, userInput: '检查变更', skill: null, fileInputs: [{ id: 'brief', path: 'C:/alpha/brief.txt' }],
    }))
  })

  it.each(['normal', 'chief'] as const)('不能把已改为 pi-durable %s 的委派切换到其他 Task，仍可拒绝', async taskType => {
    const user = userEvent.setup()
    const { task, catalog, review, update } = openReview()
    const approve = screen.getByRole('button', { name: '确认发起' })
    await vi.waitFor(() => expect(approve).toBeEnabled())
    await user.clear(screen.getByLabelText('本次要求'))
    expect(approve).toBeDisabled()
    await user.type(screen.getByLabelText('本次要求'), '核实')
    catalog.tasks[0] = { ...task, taskType, harness: 'pi-durable' }
    update(true, 'Task 发生变化')
    expect(await screen.findByText(/只能委派/)).toBeVisible()
    expect(approve).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '拒绝委派' }))
    await user.click(screen.getByRole('button', { name: '确认拒绝' }))
    expect(review.onReject).toHaveBeenCalledWith('')
    expect(review.onApprove).not.toHaveBeenCalled()
  })
})

it('Task 候选按关联 Behavior 聚合可见性，不按 Behavior 名称或顺序判断', async () => {
  const cases = [
    { id: 'hidden', flags: [false] },
    { id: 'unbound', flags: [] },
    { id: 'visible', flags: [true] },
    { id: 'mixed', flags: [false, true] },
    { id: 'reversed', flags: [true, false] },
    { id: 'all-hidden', flags: [false, false] },
  ]
  const tasks = cases.map(({ id }) => ({ ...TASK, id, name: id }))
  const behaviors = cases.flatMap(({ id, flags }) => flags.map((visible, index) => ({
    id: id + index, name: 'unbound', task_id: id, visible,
    when: '', description: '', input_rule: '', output_rule: '',
  })))
  mockFetch(url => url === '/api/tasks'
    ? jsonResponse(200, { tasks, options: RERUN_OPTIONS })
    : jsonResponse(200, dockRegistry()), () => jsonResponse(200, { behaviors }))
  render(<AgentLaunchDialog onClose={() => {}} />)
  expect(screen.queryByRole('button', { name: '派发并自动完成' })).not.toBeInTheDocument()
  const select = screen.getByRole('combobox', { name: 'Task' })
  await vi.waitFor(() => expect(select).toBeEnabled())
  expect(select).toHaveValue('unbound')
  await userEvent.setup().click(select)
  const choices = within(screen.getByRole('listbox', { name: 'Task' })).getAllByRole('option')
  expect([...new Set(choices.map(option => option.dataset.value))]).toEqual(['unbound', 'visible', 'mixed', 'reversed', ''])
})

it('普通发起入口不选中隐藏的默认 Task', async () => {
  mockFetch(url => url === '/api/tasks'
    ? jsonResponse(200, { tasks: [{ ...TASK, taskType: 'normal' }], options: RERUN_OPTIONS })
    : jsonResponse(200, dockRegistry()), () => jsonResponse(200, { behaviors: [{
      id: 'hidden', name: 'hidden', task_id: TASK.id, visible: false,
      when: '', description: '', input_rule: '', output_rule: '',
    }] }))
  render(<AgentLaunchDialog initialTaskId={TASK.id} onClose={() => {}} />)
  expect(await screen.findByText('默认 Task「tpl-1」不存在或不可选，请选择。')).toBeVisible()
  const picker = screen.getByRole('combobox', { name: 'Task' })
  expect(picker).toHaveValue('')
  expect(picker).toHaveTextContent('没有可用的 Task')
  expect(picker).toBeDisabled()
  expect(screen.getByTestId('agent-launch-submit')).toBeDisabled()
})

it('Behavior 目录失败不会把 Task 当作无关联 Behavior 放行', async () => {
  mockFetch(url => url === '/api/tasks'
    ? jsonResponse(200, { tasks: [TASK], options: RERUN_OPTIONS })
    : jsonResponse(200, dockRegistry()), () => jsonResponse(503, { message: 'Behavior 目录读取失败' }))
  render(<AgentLaunchDialog onClose={() => {}} />)
  expect(await screen.findByTestId('agent-load-error')).toHaveTextContent('Behavior 目录读取失败')
  expect(screen.getByRole('combobox', { name: 'Task' })).toBeDisabled()
  expect(screen.getByRole('combobox', { name: 'Task' })).toHaveValue('')
  expect(screen.getByTestId('agent-launch-submit')).toBeDisabled()
})

function historyPage(history: Partial<NativeSessionRecord>) {
  return jsonResponse(200, {
    sessions: [{ agentId: 'past-agent', title: '历史会话', harness: history.harness ?? 'pi', firstRecordedAt: 1_700_000_000_000, records: [
      { sessionId: 'own-native-history', harness: 'pi', firstRecordedAt: 1_700_000_000_000, displayName: '历史会话', cwd: null, ...history },
    ] }],
    page: 1, pageSize: 50, total: 1, totalPages: 1,
  })
}

function mockHistoryLaunch(history: Partial<NativeSessionRecord>, getTasks: () => Task[] = () => [TASK], options = RERUN_OPTIONS) {
  return mockFetch((url, method, body) => {
    if (url === '/api/agents/history?page=1') return historyPage(history)
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/tasks' && method === 'GET') return jsonResponse(200, { tasks: getTasks(), options })
    if (url === '/api/agents/preview' && method === 'POST') {
      const { taskId, harness } = JSON.parse(body!)
      const task = getTasks().find(task => task.id === taskId)
      if (task) return jsonResponse(200, { ...PREVIEW, taskId, harness, taskName: task.name, name: `[${task.name}] alpha · a7f3c2` })
    }
    if (url === '/api/agents' && method === 'POST') {
      const { expectedName, taskId, harness, sendInitialMessage } = JSON.parse(body!)
      return jsonResponse(202, launch('succeeded', { name: expectedName, taskId, session: { harness, sessionId: 'native-session' }, inputSubmitted: sendInitialMessage !== false }))
    }
    return jsonResponse(404, {})
  })
}

async function openHistoryRerun(user: UserEvent) {
  render(<App />)
  await clickMainTab(user, 'agent')
  await user.click(screen.getByRole('tab', { name: 'Agent 历史' }))
  await user.click(await screen.findByRole('button', { name: 'Rerun' }))
  return within(await screen.findByRole('dialog'))
}

it('Cutover 只覆盖 Rerun 的模型与思考级别，保留其余历史发起选项', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id,
    launchOptions: { harness: 'pi', dockId: 'test/alpha', skillArgs: '章节', input: '历史输入',
      trigger: { model: 'removed', thinking: 'minimal', skill: 'teach', prompt: '历史指示' } },
  }, undefined, CUTOVER_OPTIONS)
  const dialog = await openHistoryRerun(user)
  await vi.waitFor(() => expect(dialog.getByTestId('agent-launch-submit')).toBeEnabled())
  await user.click(dialog.getByTestId('agent-launch-submit'))
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    harness: 'pi', model: 'shared', thinking: 'high', skill: 'teach', prompt: '历史指示', skillArgs: '章节', input: '历史输入',
  })
})

it('Cutover 随 Task 重新预填，切换 harness 不回退默认值，后台刷新不覆盖草稿', async () => {
  const user = userEvent.setup()
  const options = { ...CUTOVER_OPTIONS }
  let first = TASK
  const second = { ...TASK, id: 'second', name: '另一 Task' }
  const { calls } = mockHistoryLaunch({}, () => [first, second], options)
  render(<AgentLaunchDialog dock="test/alpha" onClose={vi.fn()} />)
  await showLaunchOptions(user)
  const model = screen.getByLabelText('model')
  const thinking = screen.getByLabelText('thinking')
  await user.selectOptions(screen.getByLabelText('harness'), 'pi')
  expect(model).toHaveValue('shared')
  expect(thinking).toHaveValue('high')
  await user.selectOptions(thinking, 'low')
  options.cutover = { enabled: true, model: 'other', thinking: 'low' }
  first = { ...TASK, name: '已刷新' }
  act(() => announceGroupChange())
  const task = screen.getByTestId('task')
  await vi.waitFor(() => expect(task).toHaveTextContent('已刷新'))
  expect(model).toHaveValue('shared')
  expect(thinking).toHaveValue('low')
  await pickLaunchOption(user, task, second.id)
  expect(model).toHaveValue('other')
  expect(thinking).toHaveValue('low')
  await user.selectOptions(model, 'shared')
  await vi.waitFor(() => expect(screen.getByTestId('agent-launch-submit')).toBeEnabled())
  await user.click(screen.getByTestId('agent-launch-submit'))
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    taskId: second.id, harness: 'omp', model: 'shared', thinking: 'low',
  })
})

it('AH19 Rerun 使用历史快照及本次覆盖，分组刷新不丢失选择或改写 Task', async () => {
  const user = userEvent.setup()
  const prompt = '  历史 prompt\n\t原样显示 <script>文本</script>  '
  const launchOptions = {
    harness: 'pi', suite: null, taskType: 'manager', role: 'manager',
    trigger: { model: 'pi-model', thinking: 'minimal', skill: null, prompt },
    dockId: 'test/alpha', quickTitle: 'Rerun {harness} {agent.no}', input: '历史输入\n第二行',
  } as const
  let taskName = TASK.name
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id, launchOptions,
  }, () => [{ ...TASK, name: taskName, prompt: 'Task 后来保存的 prompt', skill: 'teach', suite: 'omp-tools' }])
  const dialog = await openHistoryRerun(user)
  const summary = dialog.getByText('Task prompt', { selector: 'summary' })
  const details = summary.closest('details')!
  const promptText = details.querySelector('pre')!
  expect(details).not.toHaveAttribute('open')
  expect(promptText).not.toBeVisible()
  await user.click(summary)
  expect(promptText).toBeVisible()
  expect(promptText.textContent).toBe(prompt)
  expect(promptText.querySelector('script')).toBeNull()
  expect(dialog.getByRole('textbox', { name: '快捷标题' })).toHaveValue('Rerun {harness} {agent.no}')
  await vi.waitFor(() => expect(dialog.getByTestId('agent-name-preview')).toHaveTextContent('[Rerun {harness} {agent.no}] alpha'))
  await showLaunchOptions(user)
  expect(dialog.getByTestId('task')).toHaveValue(TASK.id)
  expect(dialog.getByTestId('agent-harness')).toHaveValue('pi')
  expect(dialog.getByTestId('agent-model')).toHaveValue('pi-model')
  expect(dialog.getByTestId('agent-thinking')).toHaveValue('minimal')
  expect(dialog.getByTestId('agent-skill')).toHaveValue('')
  expect(dialog.getByTestId('agent-suite')).toHaveValue('')
  expect(dialog.queryByRole('combobox', { name: 'Herdr Workspace' })).not.toBeInTheDocument()
  expect(dialog.getByTestId('agent-input')).toHaveValue('历史输入\n第二行')
  await user.selectOptions(dialog.getByTestId('agent-thinking'), 'high')
  taskName = '已分组的 Task'
  act(() => announceGroupChange())
  await vi.waitFor(() => expect(dialog.getByTestId('task')).toHaveTextContent('已分组的 Task'))
  await vi.waitFor(() => expect(dialog.getByTestId('agent-name-preview')).toHaveTextContent('[Rerun {harness} {agent.no}] alpha'))
  expect(dialog.getByTestId('agent-thinking')).toHaveValue('high')
  expect(promptText.textContent).toBe(prompt)
  const submit = dialog.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('pi', '[Rerun {harness} {agent.no}] alpha')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toEqual({
    dock: 'test/alpha', taskId: TASK.id, agentNo: 'a7f3c2', expectedName: '[Rerun {harness} {agent.no}] alpha',
    quickTitle: 'Rerun {harness} {agent.no}', input: '历史输入\n第二行',
    harness: 'pi', suite: null, model: 'pi-model', thinking: 'high', skill: null, prompt,
  })
  expect(calls.filter(call => call.url.startsWith('/api/tasks') && call.method !== 'GET')).toEqual([])
  expect(calls.some(call => call.url === '/api/agents/resume')).toBe(false)
})

it.each([{}, { quickTitle: null }])('Rerun 未记录快捷标题时不从旧名称推断：%j', async fields => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id, displayName: '[审查] alpha · 看起来像快捷标题',
    launchOptions: { harness: 'omp', dockId: 'test/alpha', trigger: { prompt: '' }, ...fields },
  })
  const dialog = await openHistoryRerun(user)
  await vi.waitFor(() => expect(dialog.getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name))
  expect(dialog.getByRole('textbox', { name: '快捷标题' })).toHaveValue('')
  await user.click(dialog.getByTestId('agent-launch-submit'))
  await expectViewerSession('omp')
  const body = JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)
  expect(body.expectedName).toBe(PREVIEW.name)
  expect(body).not.toHaveProperty('quickTitle')
})

it('AH07 AH13 Rerun 继承仅启动，参数独立于草稿且不执行失效的初始 Skill', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id,
    launchOptions: {
      harness: 'omp', dockId: 'removed/dock', sendInitialMessage: false, skillArgs: '--old  保留',
      trigger: { prompt: '历史固定指示', skill: 'removed-skill' },
    },
  })
  const dialog = await openHistoryRerun(user)
  const send = dialog.getByRole('radio', { name: '启动并发送' })
  const only = dialog.getByRole('radio', { name: '仅启动' })
  expect(only).toBeChecked()
  expect(send).not.toBeChecked()
  await showLaunchOptions(user)
  expect(dialog.queryByTestId('agent-skill')).not.toBeInTheDocument()
  expect(dialog.queryByText('Task prompt')).not.toBeInTheDocument()
  expect(dialog.queryByTestId('agent-input')).not.toBeInTheDocument()
  const start = dialog.getByTestId('agent-launch-submit')
  expect(start).toBeDisabled()
  await pickLaunchOption(user, dialog.getByTestId('agent-dock'), 'test/alpha')
  await vi.waitFor(() => expect(start).toBeEnabled())
  await user.click(send)
  expect(send).toBeChecked()
  expect(start).toBeDisabled()
  expect(dialog.getByTestId('agent-skill')).toHaveValue('removed-skill')
  await user.click(dialog.getByText('Skill 参数', { selector: 'summary' }))
  expect(dialog.getByRole('textbox', { name: 'Skill 参数' })).toHaveValue('--old  保留')
  await user.click(dialog.getByText('Task prompt', { selector: 'summary' }))
  expect(dialog.getByText('历史固定指示', { selector: 'pre' })).toBeVisible()
  await user.type(dialog.getByTestId('agent-input'), '不应发送的本次草稿')
  await user.click(only)
  await user.click(send)
  expect(dialog.getByTestId('agent-input')).toHaveValue('不应发送的本次草稿')
  await user.click(only)
  await vi.waitFor(() => expect(start).toBeEnabled())
  await user.click(start)
  await expectViewerSession('omp')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    dock: 'test/alpha', taskId: TASK.id, sendInitialMessage: false, input: '', skill: 'removed-skill', skillArgs: '--old  保留', prompt: '历史固定指示',
  })
})

it('没有启动快照的历史会话可以手动补齐并发起', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({ harness: 'pi', cwd: PREVIEW.dock }, () => [{ ...TASK, prompt: '当前 Task prompt' }])
  const dialog = await openHistoryRerun(user)
  expect(await dialog.findByText('历史记录未保存来源 Task，请选择。')).toBeVisible()
  const task = dialog.getByRole('combobox', { name: 'Task' })
  const dock = dialog.getByRole('combobox', { name: 'Dock' })
  const submit = dialog.getByTestId('agent-launch-submit')
  expect(task).toHaveValue('')
  expect(dock).toHaveValue('')
  expect(submit).toBeDisabled()
  expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)
  await pickLaunchOption(user, task, TASK.id)
  expect(submit).toBeDisabled()
  const summary = dialog.getByText('Task prompt', { selector: 'summary' })
  await user.click(summary)
  expect(dialog.getByText('当前 Task prompt', { selector: 'pre' })).toBeVisible()
  await pickLaunchOption(user, dock, 'test/alpha')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('omp')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toEqual({
    dock: 'test/alpha', taskId: TASK.id, agentNo: 'a7f3c2', expectedName: PREVIEW.name,
    input: '',
    harness: 'omp', suite: null, model: 'default', thinking: 'default', skill: null,
  })
})

// P31: a known source Task is not evidence of its then-current defaults.
it('Rerun requires a fresh Task choice when the record only knows its source', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({ sourceTaskId: TASK.id }, () => [
    { ...TASK, prompt: '仅属于当前 Task 的指示' },
  ])
  const dialog = await openHistoryRerun(user)
  expect(await dialog.findByText('来源 Task「tpl-1」已记录，但没有可靠发起选项；请为本次发起选择 Task。')).toBeVisible()
  expect(dialog.getByTestId('task')).toHaveValue('')
  expect(dialog.getByTestId('agent-dock')).toHaveValue('')
  expect(dialog.queryByText('Task prompt')).not.toBeInTheDocument()
  expect(calls.some(call => call.url === '/api/agents/preview' || call.url === '/api/agents')).toBe(false)
  await pickLaunchOption(user, dialog.getByTestId('task'), TASK.id)
  await user.click(dialog.getByText('Task prompt'))
  expect(dialog.getByText('仅属于当前 Task 的指示')).toBeVisible()
})

it('来源 Task 删除后可手动补齐，保留空 prompt 与原先的 Retro 选择', async () => {
  const user = userEvent.setup()
  const retro = { agentId: 'retro-source', sessionId: 'retro-native', harness: 'omp' } as const
  const { calls } = mockHistoryLaunch({
    sourceTaskId: 'deleted-task',
    launchOptions: { harness: 'pi', dockId: 'test/alpha', quickTitle: '历史复盘', trigger: { prompt: '' }, retro },
  }, () => [{ ...TASK, prompt: '不应用于本次的 Task prompt' }])
  const dialog = await openHistoryRerun(user)
  expect(await dialog.findByText('来源 Task「deleted-task」不存在或不可选，请选择。')).toBeVisible()
  expect(dialog.getByText('retro-native')).toBeVisible()
  const task = dialog.getByRole('combobox', { name: 'Task' })
  expect(task).toHaveValue('')
  const summary = dialog.getByText('Task prompt', { selector: 'summary' })
  await user.click(summary)
  expect(summary.closest('details')!.querySelector('pre')!.textContent).toBe('')
  await pickLaunchOption(user, task, TASK.id)
  expect(summary.closest('details')!.querySelector('pre')!.textContent).toBe('')
  const submit = dialog.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('pi', '[历史复盘] alpha')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    taskId: TASK.id, dock: 'test/alpha', harness: 'pi', prompt: '', retro, quickTitle: '历史复盘', expectedName: '[历史复盘] alpha',
  })
})

it('Rerun 仅启动时仍显示并保留原 Console 复盘记录', async () => {
  const user = userEvent.setup()
  const retro = { agentId: 'console-source', conversationId: 42 }
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id,
    launchOptions: { harness: 'omp', dockId: 'test/alpha', retro, sendInitialMessage: false },
  })
  const dialog = await openHistoryRerun(user)
  const source = within(dialog.getByLabelText('复盘记录'))
  expect(source.getByText('console-source')).toBeVisible()
  expect(source.getByText('42')).toBeVisible()
  expect(dialog.getByRole('radio', { name: '仅启动' })).toBeChecked()
  const submit = dialog.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('omp')
  const body = JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)
  expect(body.retro).toEqual(retro)
  expect(body.sendInitialMessage).toBe(false)
})

it('Rerun 切换 Task 后保留快捷标题，其他选项使用新 Task 的默认值', async () => {
  const user = userEvent.setup()
  const other = { ...TASK, id: 'tpl-2', name: '另一 Task', prompt: '另一 Task 的 prompt' }
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id,
    launchOptions: { harness: 'pi', dockId: 'test/alpha', quickTitle: '历史名称', trigger: { prompt: '历史 prompt' } },
  }, () => [TASK, other])
  const dialog = await openHistoryRerun(user)
  const task = dialog.getByRole('combobox', { name: 'Task' })
  await vi.waitFor(() => expect(task).toHaveValue(TASK.id))
  await pickLaunchOption(user, task, other.id)
  expect(dialog.getByRole('textbox', { name: '快捷标题' })).toHaveValue('历史名称')
  await user.click(dialog.getByText('Task prompt', { selector: 'summary' }))
  expect(dialog.getByText(other.prompt, { selector: 'pre' })).toBeVisible()
  const submit = dialog.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('omp', '[历史名称] alpha')
  const body = JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)
  expect(body).toMatchObject({ taskId: other.id, harness: 'omp', quickTitle: '历史名称', expectedName: '[历史名称] alpha' })
  expect(body).not.toHaveProperty('prompt')
})

it('保留不可用的历史选项，修正每项后才允许预览和发起', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({
    sourceTaskId: TASK.id,
    launchOptions: {
      dockId: 'removed/dock', harness: 'pi', suite: 'removed-suite',
      trigger: { model: 'removed-model', thinking: 'removed-thinking', skill: 'removed-skill' },
    },
  }, undefined, { ...RERUN_OPTIONS, harnesses: ['omp'] })
  const dialog = await openHistoryRerun(user)
  await showLaunchOptions(user)
  const harness = await dialog.findByTestId('agent-harness')
  const dock = dialog.getByTestId('agent-dock')
  const model = dialog.getByTestId('agent-model')
  const skill = dialog.getByTestId('agent-skill')
  const suite = dialog.getByTestId('agent-suite')
  const submit = dialog.getByTestId('agent-launch-submit')
  expect(dock).toHaveValue('removed/dock')
  expect(dock).toHaveTextContent('removed/dock')
  for (const [select, label, value] of [
    [harness, 'pi（不可用）', 'pi'],
    [model, 'removed-model（不可用）', 'removed-model'],
    [dialog.getByTestId('agent-thinking'), 'removed-thinking（不可用）', 'removed-thinking'],
    [skill, '/removed-skill（不可用）', 'removed-skill'],
    [suite, 'removed-suite（不可用，保留引用）', 'removed-suite'],
  ] as const) {
    expect(select).toHaveValue(value)
    expect(within(select).getByRole('option', { name: label })).toBeDisabled()
  }
  expect(await dialog.findByText('Dock「removed/dock」不可用，请选择已登记 Dock。')).toBeVisible()
  expect(submit).toBeDisabled()
  expect(calls.some(call => call.url === '/api/agents/preview' || call.url === '/api/agents')).toBe(false)
  await pickLaunchOption(user, dock, 'test/alpha')
  await user.selectOptions(model, 'default')
  await user.selectOptions(skill, '')
  await user.selectOptions(suite, '')
  expect(dialog.getByRole('alert')).toHaveTextContent('harness「pi」不可用')
  expect(submit).toBeDisabled()
  expect(calls.some(call => call.url === '/api/agents/preview' || call.url === '/api/agents')).toBe(false)
  await user.selectOptions(harness, 'omp')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('omp')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    dock: 'test/alpha', harness: 'omp', model: 'default', thinking: 'default', skill: null, suite: null,
  })
})

it('历史 Retro 使用所选 Pi 记录发起，成功后打开新的 OMP 会话', async () => {
  const user = userEvent.setup()
  const { calls } = mockHistoryLaunch({ harness: 'pi', cwd: PREVIEW.dock }, () => [{ ...TASK, id: 'task-retro' }])
  render(<App />)
  await clickMainTab(user, 'agent')
  await user.click(screen.getByRole('tab', { name: 'Agent 历史' }))
  await user.click(await screen.findByRole('button', { name: 'Retro' }))
  const submit = screen.getByTestId('agent-launch-submit')
  await vi.waitFor(() => expect(submit).toBeEnabled())
  await user.click(submit)
  await expectViewerSession('omp')
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!).retro).toEqual({
    agentId: 'past-agent', harness: 'pi', sessionId: 'own-native-history',
  })
})

it('复盘没有历史目录时不使用 Task 的默认 Dock', async () => {
  const task = { ...TASK, id: 'task-retro', defaultDock: 'test/alpha' }
  const { calls } = mockFetch((url, method) => {
    if (url === '/api/docks' && method === 'GET') {
      return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    }
    if (url === '/api/tasks' && method === 'GET') {
      return jsonResponse(200, {
        tasks: [task],
        options: { harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
      })
    }
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  })

  render(<AgentLaunchDialog initialTaskId={task.id} retro={{ selector: { agentId: "retro-agent", sessionId: "retro-native", harness: "omp" }, cwd: null }} onClose={() => {}} />)
  const dock = screen.getByTestId('agent-dock')
  await vi.waitFor(() => expect(screen.getByTestId('task')).toHaveValue(task.id))
  await userEvent.setup().click(dock)
  expect(within(await screen.findByRole('group', { name: '全部 Dock' })).getByRole('option', { name: 'test/alpha' })).toBeVisible()
  expect(dock).toHaveValue('')
  expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)
})

it.each(['code-review', ''])('本次 Skill %s 可替换或取消，切换 Task 和重新打开重载默认值', async (choice) => {
  const user = userEvent.setup()
  let savedSkill = 'teach'
  const second = { ...TASK, id: 'tpl-2', name: '另一 Task', harness: 'pi', suite: 'pi-tools', model: 'pi-model', thinking: 'minimal', skill: 'code-review' }
  const { calls } = mockFetch((url, method, body) => {
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/docks/overview?offset=0') return dockOverview(PREVIEW.dock)
    if (url === '/api/tasks') return jsonResponse(200, {
      tasks: [{ ...TASK, skill: savedSkill }, second],
      options: {
        harnesses: ['omp', 'pi'], models: ['default', 'pi-model'],
        thinking: { omp: { default: [] }, pi: { default: [], 'pi-model': ['minimal'] } }, skills: ['teach', 'code-review'],
        suites: [{ suiteType: 'feature', id: 'pi-tools', name: '工具', harness: 'pi', skills: [], extensions: [], prompts: [], codemode: 'on' }],
      },
    })
    if (url === '/api/agents/preview') {
      const { taskId, harness } = JSON.parse(body!)
      const task = taskId === second.id ? second : TASK
      return jsonResponse(200, { ...PREVIEW, taskId, harness, taskName: task.name, name: `[${task.name}] alpha · a7f3c2` })
    }
    if (url === '/api/agents' && method === 'POST') return jsonResponse(202, launch('succeeded', { name: '[本次名称 · {harness}] alpha' }))
    return jsonResponse(404, {})
  })
  render(<App />)
  let dialog = await openDialog(user, 0)
  await showLaunchOptions(user)
  let skill = await within(dialog).findByRole('combobox', { name: '初始 Skill' })
  await vi.waitFor(() => expect(skill).toHaveValue('teach'))
  const harness = within(dialog).getByTestId('agent-harness')
  const suite = within(dialog).getByTestId('agent-suite')
  const model = within(dialog).getByTestId('agent-model')
  const thinking = within(dialog).getByTestId('agent-thinking')
  const preview = within(dialog).getByTestId('agent-name-preview')
  const title = within(dialog).getByRole('textbox', { name: '快捷标题' })
  await vi.waitFor(() => expect(preview).toHaveTextContent(PREVIEW.name))
  await user.click(title)
  await user.paste('本次名称 · {harness}')
  await user.selectOptions(harness, 'pi')
  await vi.waitFor(() => expect(preview).toHaveTextContent('[本次名称 · {harness}] alpha'))
  await user.selectOptions(suite, 'pi-tools')
  await user.selectOptions(model, 'pi-model')
  await user.selectOptions(thinking, 'minimal')
  await user.selectOptions(skill, '')
  await pickLaunchOption(user, within(dialog).getByTestId('task'), second.id)
  expect(harness).toHaveValue('pi')
  expect(suite).toHaveValue('pi-tools')
  expect(model).toHaveValue('pi-model')
  expect(thinking).toHaveValue('minimal')
  expect(skill).toHaveValue('code-review')
  await pickLaunchOption(user, within(dialog).getByTestId('task'), TASK.id)
  expect(harness).toHaveValue('omp')
  expect(suite).toHaveValue('')
  expect(model).toHaveValue('default')
  expect(thinking).toHaveValue('default')
  expect(skill).toHaveValue('teach')
  await user.selectOptions(skill, choice)
  await user.type(within(dialog).getByTestId('agent-input'), '本次输入')
  await vi.waitFor(() => expect(within(dialog).getByTestId('agent-launch-submit')).toBeEnabled())
  await user.click(within(dialog).getByTestId('agent-launch-submit'))
  await expectViewerSession('omp', '[本次名称 · {harness}] alpha')
  const body = JSON.parse(calls.find(call => call.url === '/api/agents')?.body ?? '{}')
  expect(body).toMatchObject({ taskId: TASK.id, skill: choice || null, input: '本次输入' })
  expect(calls.filter(call => call.url.startsWith('/api/tasks') && call.method !== 'GET')).toEqual([])
  savedSkill = 'code-review'
  dialog = await openDialog(user, 0)
  expect(within(dialog).getByRole('textbox', { name: '快捷标题' })).toHaveValue('')
  await showLaunchOptions(user)
  skill = await within(dialog).findByRole('combobox', { name: '初始 Skill' })
  await vi.waitFor(() => expect(skill).toHaveValue('code-review'))
})

it.each(['working', ''])('默认 Suite 无法组合时保留 Task，只按手选的 %s 预览和发起', async choice => {
  const user = userEvent.setup()
  const task = { ...TASK, suite: 'broken' }
  const { calls } = mockFetch((url, method) => {
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [task], options: {
      harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] } }, skills: [],
      suites: [{ suiteType: 'feature', id: 'working', name: '可用', harness: 'omp', skills: [], extensions: [], bricks: ['tools'] }],
    } })
    if (url === '/api/agents/preview') return jsonResponse(200, PREVIEW)
    if (url === '/api/agents' && method === 'POST') return jsonResponse(202, launch('succeeded'))
    return jsonResponse(404, {})
  })
  const onClose = vi.fn()
  render(<AgentLaunchDialog dock="test/alpha" initialTaskId={task.id} onClose={onClose} />)
  const suite = await screen.findByRole('combobox', { name: 'Suite' })
  expect(suite).toHaveValue('broken')
  expect(within(suite).getByRole('option', { name: /broken.*保留引用/ })).toBeDisabled()
  const submit = screen.getByTestId('agent-launch-submit')
  expect(submit).toBeDisabled()
  expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)
  await user.selectOptions(suite, choice)
  await vi.waitFor(() => expect(screen.getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name))
  await user.click(submit)
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  const requests = calls.filter(call => call.url === '/api/agents/preview' || call.url === '/api/agents')
  expect(requests.map(call => call.url)).toEqual(['/api/agents/preview', '/api/agents'])
  for (const request of requests) expect(JSON.parse(request.body!)).toMatchObject({ taskId: task.id, suite: choice || null })
  expect(calls.filter(call => call.url.startsWith('/api/tasks') && call.method !== 'GET')).toEqual([])
})

it.each(['pi-tools', ''])('切换 harness 保留不兼容的 Suite，显式选择 %s 后才预览和发起', async (choice) => {
  const user = userEvent.setup()
  const task = { ...TASK, suite: 'omp-tools', model: 'omp-model', thinking: 'high', skill: 'teach' }
  const options = {
    harnesses: ['omp', 'pi'],
    models: ['default', 'omp-model', 'pi-model'],
    thinking: { omp: { default: [], 'omp-model': ['high'] }, pi: { default: [], 'pi-model': ['minimal'] } },
    skills: ['teach'],
    suites: [
      { suiteType: 'system', id: 'omp-system', name: 'OMP System', harness: 'omp', skills: [], extensions: [] },
      { suiteType: 'feature', id: 'omp-tools', name: '工具', harness: 'omp', skills: [], extensions: [] },
      { suiteType: 'feature', id: 'pi-tools', name: '工具', harness: 'pi', skills: [], extensions: [], prompts: [], codemode: 'on' },
    ],
  }
  const { calls } = mockFetch((url, method, body) => {
    if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [task], options })
    if (url === '/api/agents/preview') {
      const { harness } = JSON.parse(body!)
      return jsonResponse(200, { ...PREVIEW, harness })
    }
    if (url === '/api/agents' && method === 'POST') return jsonResponse(202, launch('succeeded', { session: { harness: 'pi', sessionId: 'native-session' } }))
    return jsonResponse(404, {})
  })
  const onClose = vi.fn()
  render(<AgentLaunchDialog dock="test/alpha" onClose={onClose} />)
  const preview = screen.getByTestId('agent-name-preview')
  await vi.waitFor(() => expect(preview).toHaveTextContent(PREVIEW.name))
  await showLaunchOptions(user)
  const harness = screen.getByTestId('agent-harness')
  const suite = screen.getByTestId('agent-suite')
  const model = screen.getByTestId('agent-model')
  const thinking = screen.getByTestId('agent-thinking')
  const skill = screen.getByRole('combobox', { name: '初始 Skill' })
  const submit = screen.getByTestId('agent-launch-submit')
  expect(harness).toHaveValue('omp')
  expect(suite).toHaveValue('omp-tools')
  expect(model).toHaveValue('omp-model')
  expect(thinking).toHaveValue('high')

  await user.selectOptions(harness, 'pi')
  expect(model).toHaveValue('default')
  expect(thinking).toHaveValue('default')
  expect(skill).toHaveValue('teach')
  expect(suite).toHaveValue('omp-tools')
  expect(within(suite).getByRole('option', { name: /保留引用/ })).toBeDisabled()
  expect(screen.getByTestId('agent-suite-issue')).toHaveTextContent('不适用于 pi')
  expect(preview).toHaveAttribute('data-state', 'unavailable')
  expect(submit).toBeDisabled()
  expect(calls.filter(call => call.url === '/api/agents/preview').map(call => JSON.parse(call.body!))).toEqual([
    { dock: 'test/alpha', taskId: TASK.id, harness: 'omp', suite: 'omp-tools' },
  ])
  expect(calls.some(call => call.url === '/api/agents')).toBe(false)

  await user.selectOptions(suite, choice)
  await vi.waitFor(() => expect(preview).toHaveTextContent(PREVIEW.name))
  expect(within(model).queryByRole('option', { name: 'omp-model' })).toBeNull()
  await user.selectOptions(model, 'pi-model')
  await user.selectOptions(thinking, 'minimal')
  await user.click(submit)
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(JSON.parse(calls.filter(call => call.url === '/api/agents/preview').at(-1)!.body!)).toEqual({
    dock: 'test/alpha', taskId: TASK.id, harness: 'pi', suite: choice || null,
  })
  expect(JSON.parse(calls.find(call => call.url === '/api/agents')!.body!)).toMatchObject({
    taskId: TASK.id, harness: 'pi', suite: choice || null, model: 'pi-model', thinking: 'minimal', skill: 'teach', expectedName: PREVIEW.name,
  })
  expect(calls.filter(call => call.url.startsWith('/api/tasks') && call.method !== 'GET')).toEqual([])
})

it.each(['succeeded', 'failed'])('在发起请求返回前关闭，保留新草稿且仅在成功后为原本为空的 viewer 选中会话：%s', async stage => {
  const user = userEvent.setup()
  const post = Promise.withResolvers<Response>()
  const poll = Promise.withResolvers<Response>()
  const { calls } = mockNativeLaunch(url => {
    if (url === '/api/agents') return post.promise
    if (url === '/api/agents/bc-1') return poll.promise
    return jsonResponse(404, {})
  })
  render(<App />)
  const first = await submitLaunch(user)
  await user.click(within(first).getByTestId('agent-launch-close'))
  const next = within(await openDialog(user, 0))
  const draft = next.getByTestId('agent-input')
  await user.type(draft, '下一次发起')
  await act(() => post.resolve(jsonResponse(202, launch('starting'))))
  await vi.waitFor(() => expect(calls.some(call => call.url === '/api/agents/bc-1')).toBe(true))
  const result = stage === 'succeeded' ? launch('succeeded') : launch('failed', {
    agentId: 'connected', harnessStartOutcome: 'started', inputOutcome: 'unknown', canResend: true,
    failure: { stage: 'submit', code: 'herdr-timeout', message: '原始回执丢失' },
  })
  await act(() => poll.resolve(jsonResponse(200, result)))
  expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
  expect(draft).toBeVisible()
  expect(draft).toHaveValue('下一次发起')
  await user.click(next.getByTestId('agent-launch-close'))
  if (stage === 'succeeded') {
    await screen.findByRole('tab', { name: 'viewer' })
    expect(screen.getByRole('tab', { name: 'dock', selected: true })).toBeVisible()
    await clickMainTab(user, 'viewer')
    await expectViewerSession('omp')
  } else {
    expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  }
  expect(calls.filter(call => call.url === '/api/agents')).toHaveLength(1)
})

it.each([false, true])('关闭后的 OMP 发起不抢占后发的 Pi 会话，按原生身份去重，已手动打开：%s', async alreadyOpen => {
  const user = userEvent.setup()
  const poll = Promise.withResolvers<Response>()
  const { calls } = mockNativeLaunch((url, method, body) => {
    if (url === '/api/agents' && method === 'POST') {
      if (JSON.parse(body!).harness === 'omp') return jsonResponse(202, launch('starting'))
      return jsonResponse(202, launch('succeeded', {
        launchId: 'bc-2', name: '[Pi] alpha', session: { harness: 'pi', sessionId: 'native-session' },
      }))
    }
    if (url === '/api/agents/bc-1') return poll.promise
    if (url === '/api/agents/history?page=1') return historyPage({ harness: 'omp', sessionId: 'native-session', displayName: PREVIEW.name })
    return jsonResponse(404, {})
  })
  render(<App />)
  const first = await submitLaunch(user)
  await vi.waitFor(() => expect(calls.some(call => call.url === '/api/agents/bc-1')).toBe(true))
  await user.click(within(first).getByTestId('agent-launch-close'))
  if (alreadyOpen) {
    await clickMainTab(user, 'agent')
    await user.click(screen.getByRole('tab', { name: 'Agent 历史' }))
    await user.click(await screen.findByRole('button', { name: 'view' }))
    await expectViewerSession('omp')
  }
  await clickMainTab(user, 'task')
  await user.click(await screen.findByTestId('task-launch-agent'))
  await showLaunchOptions(user)
  await user.selectOptions(screen.getByTestId('agent-harness'), 'pi')
  await user.type(screen.getByRole('textbox', { name: '快捷标题' }), 'Pi')
  await vi.waitFor(() => expect(screen.getByTestId('agent-launch-submit')).toBeEnabled())
  await user.click(screen.getByTestId('agent-launch-submit'))
  await expectViewerSession('pi', '[Pi] alpha')
  await act(() => poll.resolve(jsonResponse(200, launch('succeeded'))))
  const list = await expectViewerSession('pi', '[Pi] alpha')
  const omp = await list.findByRole('button', { name: /OMP ·/ })
  expect(list.getAllByRole('button', { name: /(?:PI|OMP) ·/ })).toHaveLength(2)
  await user.click(omp)
  await expectViewerSession('omp')
})

describe('从 Dock 发起 Agent：名称预览与阶段', () => {
  it('从 Dock 行发起 Agent，快捷标题取代 Task 名称和编号，按字面实时预览且不再请求编号', async () => {
    const user = userEvent.setup()
    const beta = { ...PREVIEW, dock: 'D:\work\checkout', dockName: 'beta', name: '[审查] beta · a7f3c2' }
    const { calls } = mockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([
          { id: 'test/alpha', path: PREVIEW.dock }, { id: 'test/beta', path: beta.dock },
        ]))
      }
      if (url === '/api/docks/overview?offset=0' && method === 'GET') {
        return dockOverview(PREVIEW.dock, beta.dock)
      }
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, {
          tasks: [{ ...TASK, defaultDock: 'test/alpha' }],
          options: { harnesses: ['omp', 'pi'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
        })
      }
      if (url === '/api/agents/preview' && method === 'POST') {
        return jsonResponse(200, beta)
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    const list = await screen.findByTestId('dock-list')
    const rows = within(list).getAllByTestId('dock-item')

    await user.click(within(rows[1]).getByTestId('dock-launch-agent'))
    const dialog = screen.getByTestId('agent-launch-dialog')
    expect(within(dialog).getByTestId('agent-dock')).toHaveValue('test/beta')

    const preview = await within(dialog).findByTestId('agent-name-preview')
    await vi.waitFor(() => expect(preview).toHaveTextContent(beta.name))
    expect(within(dialog).getByTestId('agent-dock')).toHaveValue('test/beta')
    const title = within(dialog).getByRole('textbox', { name: '快捷标题' })
    expect(title).toBeVisible()
    expect(title).toHaveValue('')
    const requestCount = calls.length
    await user.click(title)
    await user.paste('  发布  {agent.no} · {harness}  ')
    expect(preview.textContent).toBe('[发布  {agent.no} · {harness}] beta')
    await user.keyboard('{Enter}')
    expect(title).not.toHaveFocus()
    expect(title).toHaveValue('发布  {agent.no} · {harness}')
    await user.clear(title)
    expect(preview.textContent).toBe(beta.name)
    expect(within(dialog).getByTestId('agent-launch-submit')).toBeEnabled()
    expect(calls).toHaveLength(requestCount)

    const previewCall = calls.find((call) => call.url === '/api/agents/preview')
    expect(previewCall?.method).toBe('POST')
    expect(JSON.parse(previewCall?.body ?? '{}')).toEqual({
      dock: 'test/beta',
      taskId: 'tpl-1',
      harness: 'omp',
      suite: null,
    })
  })

  it('切换 Task 保留快捷标题和预览名称，拒绝后仍可用本次编辑重试', async () => {
    const user = userEvent.setup()
    const second = { ...TASK, id: 'tpl-2', name: '发布', harness: 'pi' }
    const secondPreview = { ...PREVIEW, taskId: second.id, taskName: second.name, harness: second.harness, agentNo: 'b8c9d0', name: '[发布] alpha · b8c9d0' }
    let attempts = 0
    const { calls } = mockFetch((url, method, body) => {
      if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: PREVIEW.dock }]))
      if (url === '/api/docks/overview?offset=0') return dockOverview(PREVIEW.dock)
      if (url === '/api/tasks') return jsonResponse(200, { tasks: [TASK, second], options: { harnesses: ['omp', 'pi'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] } })
      if (url === '/api/agents/preview') return jsonResponse(200, JSON.parse(body ?? '{}').taskId === second.id ? secondPreview : PREVIEW)
      if (url === '/api/agents' && method === 'POST') {
        attempts += 1
        return attempts === 1
          ? jsonResponse(409, { code: 'name-conflict', message: '名称已过期，请重试。' })
          : jsonResponse(202, launch('succeeded', { name: '[发布  {agent.no}] alpha', taskId: second.id, session: { harness: 'pi', sessionId: 'native-session' } }))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })
    render(<App />)
    const beforeDialog = calls.length
    const dialog = await openDialog(user, 0)
    const title = within(dialog).getByRole('textbox', { name: '快捷标题' })
    const preview = within(dialog).getByTestId('agent-name-preview')
    await vi.waitFor(() => expect(preview).toHaveTextContent(PREVIEW.name))
    await user.type(title, '临时名称')
    await pickLaunchOption(user, within(dialog).getByTestId('task'), second.id)
    await vi.waitFor(() => expect(preview).toHaveTextContent('[临时名称] alpha'))
    expect(title).toHaveValue('临时名称')
    const requestCount = calls.length
    await user.clear(title)
    expect(preview).toHaveTextContent(secondPreview.name)
    await user.paste('  发布  {agent.no}  ')
    expect(calls).toHaveLength(requestCount)
    const submit = within(dialog).getByTestId('agent-launch-submit')
    await user.click(submit)
    expect(JSON.parse(calls.find((call) => call.url === '/api/agents')?.body ?? '{}')).toEqual({
      dock: 'test/alpha', taskId: second.id, agentNo: secondPreview.agentNo,
      quickTitle: '发布  {agent.no}', expectedName: '[发布  {agent.no}] alpha', input: '',
      harness: 'pi', suite: null, model: 'default', thinking: 'default', skill: null,
    })
    expect(await within(dialog).findByTestId('agent-request-error')).toHaveTextContent('名称已过期')
    await vi.waitFor(() => expect(submit).toBeEnabled())
    expect(preview.textContent).toBe('[发布  {agent.no}] alpha')
    expect(title).toBeEnabled()
    await user.click(submit)
    await expectViewerSession('pi', '[发布  {agent.no}] alpha')
    expect(calls.filter((call) => call.url === '/api/agents/preview')).toHaveLength(3)
    expect(calls.slice(beforeDialog).filter((call) => call.url === '/api/tasks')).toHaveLength(1)
  })

  it('AH19 输入就绪早于身份和接入时独立更新，提交确认后才关闭弹窗并打开原生会话', async () => {
    const user = userEvent.setup()
    const progress = { nativeIdentity: false, registered: false, admitted: false, inputReady: false, inputRequired: null }
    const ready = { ...progress, inputReady: true }
    const registered = { ...ready, registered: true }
    const admitted = { ...registered, nativeIdentity: true, admitted: true, inputRequired: true }
    const snapshots = [
      launch('initializing', { harnessStartOutcome: 'started', progress: ready }),
      launch('initializing', { harnessStartOutcome: 'started', progress: {
        ...registered, retryCount: 1, lastError: '上报超时',
      } }),
      launch('submitting', { harnessStartOutcome: 'started', progress: {
        ...admitted, retryCount: 2, lastError: '接收端暂时无法接受输入',
      } }),
      launch('succeeded', { harnessStartOutcome: 'started', progress: admitted }),
    ]
    const { calls } = mockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      }
      if (url === '/api/docks/overview?offset=0' && method === 'GET') {
        return dockOverview(PREVIEW.dock)
      }
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, {
          tasks: [TASK],
          options: { harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
        })
      }
      if (url === '/api/agents/preview' && method === 'POST') {
        return jsonResponse(200, PREVIEW)
      }
      if (url === '/api/agents' && method === 'POST') {
        return jsonResponse(202, launch('starting', { progress }))
      }
      if (url === '/api/agents/bc-1' && method === 'GET') {
        return jsonResponse(200, snapshots.shift())
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    const dialog = await openDialog(user, 0)
    await user.type(within(dialog).getByTestId('agent-input'), '检查登录逻辑')
    await vi.waitFor(() =>
      expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name),
    )
    await user.click(within(dialog).getByTestId('agent-launch-submit'))

    const panel = within(dialog).getByLabelText('发起进度')
    expect(panel).toHaveTextContent('准备启动环境已完成')
    expect(panel).toHaveTextContent('启动终端正在启动初始化 Harness待初始化')
    expect(within(dialog).getByTestId('agent-input')).toHaveValue('检查登录逻辑')
    expect(within(dialog).queryByRole('progressbar')).toBeNull()
    expect(await within(panel).findByText('已就绪')).toBeVisible()
    expect(panel).toHaveTextContent('初始化 Harness正在等待 OMP 初始化原生会话身份等待确认')
    expect(panel).toHaveTextContent('Agent 接入等待接入')
    expect(panel).toHaveTextContent('提交初始指示待提交')
    expect(await within(panel).findByText('已登记，等待确认')).toBeVisible()
    expect(panel).toHaveTextContent('Agent 接入已登记，等待确认正在重试（第 1 次）最近失败：上报超时')
    expect(panel).not.toHaveTextContent('Agent 已接入')
    expect(await within(panel).findByText('正在提交初始指示')).toBeVisible()
    expect(panel).toHaveTextContent('提交初始指示正在提交初始指示正在重试（第 2 次）最近失败：接收端暂时无法接受输入')
    expect(panel).not.toHaveTextContent('上报超时')
    expect(panel).toHaveTextContent('初始化 Harness已完成原生会话身份已确认')
    expect(panel).toHaveTextContent('Agent 已接入')
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
    expect(dialog).toBeVisible()
    await expectViewerSession('omp')

    const launchCall = calls.find((call) => call.url === '/api/agents')
    const body = JSON.parse(launchCall?.body ?? '{}')
    expect(body).toEqual({
      dock: 'test/alpha',
      taskId: 'tpl-1',
      agentNo: PREVIEW.agentNo,
      expectedName: PREVIEW.name,
      input: '检查登录逻辑',
      harness: 'omp', suite: null, model: 'default', thinking: 'default', skill: null,
    })
    expect(body).not.toHaveProperty('workspace')
    expect(body).not.toHaveProperty('workspaceTarget')
  })

  it.each([
    { stage: 'workspace', code: 'workspace-ambiguous', message: 'Herdr App Space「alpha」重名，请修改名称后重试。' },
    { stage: 'tab', code: 'herdr-unavailable', message: '无法确认终端位置。' },
  ])('$stage 无法放置且确认未启动时保留表单并允许主动重试', async failure => {
    const user = userEvent.setup()
    let attempts = 0
    let resolveRetry!: (response: Response) => void
    const retryResponse = new Promise<Response>((resolve) => { resolveRetry = resolve })
    const { calls } = mockFetch((url, method) => {
      if (url === '/api/docks') return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      if (url === '/api/tasks') {
        return jsonResponse(200, {
          tasks: [TASK],
          options: { harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
        })
      }
      if (url === '/api/agents/preview') return jsonResponse(200, PREVIEW)
      if (url === '/api/agents' && method === 'POST') {
        attempts += 1
        return attempts === 1 ? jsonResponse(202, launch('starting')) : retryResponse
      }
      if (url === '/api/agents/bc-1') {
        return jsonResponse(200, launch('failed', {
          harnessStartOutcome: 'not_started',
          failure,
        }))
      }
      if (url === '/api/agents/bc-2') {
        return jsonResponse(200, launch('succeeded', { launchId: 'bc-2' }))
      }
      return jsonResponse(404, {})
    })
    const onClose = vi.fn()
    render(<AgentLaunchDialog dock="test/alpha" onClose={onClose} />)
    const dialog = screen.getByTestId('agent-launch-dialog')
    const title = within(dialog).getByRole('textbox', { name: '快捷标题' })
    const input = within(dialog).getByTestId('agent-input')
    const submit = within(dialog).getByTestId('agent-launch-submit')
    await vi.waitFor(() => expect(submit).toBeEnabled())
    await user.type(input, '保留我的初始指示')
    const quickTitle = '保留名称 {agent.no}'
    const expectedName = '[保留名称 {agent.no}] alpha'
    await user.click(title)
    await user.paste(quickTitle)
    expect(title).toHaveValue(quickTitle)
    await user.click(submit)
    const feedback = await within(dialog).findByTestId('agent-launch-failure')
    if (failure.stage === 'workspace') expect(feedback.textContent).toBe(`发起失败：${failure.message}`)
    else expect(feedback).toHaveTextContent('准备终端')
    expect(submit).toBeEnabled()
    expect(title).toBeEnabled()
    expect(input).toBeEnabled()
    expect(within(dialog).getByTestId('task')).toBeEnabled()
    expect(within(dialog).getByTestId('task')).toHaveValue(TASK.id)
    expect(input).toHaveValue('保留我的初始指示')
    expect(title).toHaveValue(quickTitle)
    expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(expectedName)
    expect(attempts).toBe(1)
    await user.dblClick(submit)
    expect(attempts).toBe(2)
    expect(submit).toBeDisabled()
    resolveRetry(jsonResponse(202, launch('starting', { launchId: 'bc-2' })))
    expect(await within(dialog).findByText('正在启动')).toBeVisible()
    expect(submit).toBeDisabled()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const bodies = calls.filter((call) => call.url === '/api/agents').map((call) => JSON.parse(call.body ?? '{}'))
    expect(bodies).toEqual([
      { dock: 'test/alpha', taskId: TASK.id, agentNo: PREVIEW.agentNo,
        expectedName, quickTitle, input: '保留我的初始指示', harness: 'omp', suite: null, model: 'default', thinking: 'default', skill: null },
      { dock: 'test/alpha', taskId: TASK.id, agentNo: PREVIEW.agentNo,
        expectedName, quickTitle, input: '保留我的初始指示', harness: 'omp', suite: null, model: 'default', thinking: 'default', skill: null },
    ])
    expect(calls.filter((call) => call.url === '/api/agents/preview')).toHaveLength(1)
  })

  it.each(['tab', 'start', 'submit'])('%s 阶段失败仍锁定表单且不能重复发起', async (stage) => {
    const user = userEvent.setup()
    const { calls } = mockLaunchFailure(launch('failed', {
      failure: { stage, code: 'herdr-command-failed', message: '保留失败现场' },
    }))
    render(<App />)
    const dialog = await submitLaunch(user)
    await within(dialog).findByTestId('agent-launch-failure')
    for (const control of [
      within(dialog).getByTestId('agent-launch-submit'),
      within(dialog).getByTestId('task'),
      within(dialog).getByTestId('agent-input'),
      within(dialog).getByTestId('agent-quick-title'),
      within(dialog).getByRole('radio', { name: '启动并发送' }),
      within(dialog).getByRole('radio', { name: '仅启动' }),
    ]) expect(control).toBeDisabled()
    await user.click(within(dialog).getByTestId('agent-launch-submit'))
    expect(calls.filter((call) => call.url === '/api/agents')).toHaveLength(1)
  })

  it('就绪或提交任一失败都不显示成功，并保留已知定位信息', async () => {
    const user = userEvent.setup()
    mockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      }
      if (url === '/api/docks/overview?offset=0' && method === 'GET') {
        return dockOverview(PREVIEW.dock)
      }
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, {
          tasks: [TASK],
          options: { harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
        })
      }
      if (url === '/api/agents/preview' && method === 'POST') {
        return jsonResponse(200, PREVIEW)
      }
      if (url === '/api/agents' && method === 'POST') {
        return jsonResponse(202, launch('starting'))
      }
      if (url === '/api/agents/bc-1' && method === 'GET') {
        return jsonResponse(
          200,
          launch('failed', {
            failure: {
              stage: 'start',
              code: 'herdr-command-failed',
              message: 'harness 没有在时限内就绪。',
            },
          }),
        )
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    const dialog = await openDialog(user, 0)
    await vi.waitFor(() =>
      expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name),
    )
    await user.click(within(dialog).getByTestId('agent-launch-submit'))

    const failure = await within(dialog).findByTestId('agent-launch-failure')
    expect(failure).toHaveTextContent('启动 harness')
    expect(failure).toHaveTextContent('harness 没有在时限内就绪。')
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
  })

  it('AH07 空正文仍须输入就绪，成功后打开原生会话', async () => {
    const user = userEvent.setup()
    const progress = { nativeIdentity: true, registered: true, admitted: false, inputReady: false, inputRequired: null }
    const { calls } = mockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      }
      if (url === '/api/docks/overview?offset=0' && method === 'GET') {
        return dockOverview(PREVIEW.dock)
      }
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, {
          tasks: [TASK],
          options: { harnesses: ['omp'], models: ['default'], thinking: { omp: { default: [] }, pi: { default: [] } }, skills: [], suites: [] },
        })
      }
      if (url === '/api/agents/preview' && method === 'POST') {
        return jsonResponse(200, PREVIEW)
      }
      if (url === '/api/agents' && method === 'POST') {
        return jsonResponse(202, launch('initializing', { harnessStartOutcome: 'started', progress }))
      }
      if (url === '/api/agents/bc-1' && method === 'GET') {
        return jsonResponse(
          200,
          launch('succeeded', { harnessStartOutcome: 'started', agentId: 'online', inputSubmitted: false,
            progress: { ...progress, admitted: true, inputReady: true, inputRequired: false } }),
        )
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    const dialog = await openDialog(user, 0)
    await vi.waitFor(() =>
      expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name),
    )
    expect(within(dialog).getByTestId('agent-input')).toHaveValue('')
    await user.type(within(dialog).getByRole('textbox', { name: '快捷标题' }), '   ')
    expect(within(dialog).getByTestId('agent-name-preview')).toHaveTextContent(PREVIEW.name)
    await user.click(within(dialog).getByTestId('agent-launch-submit'))

    const panel = within(dialog).getByLabelText('发起进度')
    expect(panel).toHaveTextContent('已登记，等待确认')
    expect(panel).toHaveTextContent('输入就绪等待就绪')
    await expectViewerSession('omp')
    const launchCall = calls.find(
      (call) => call.url === '/api/agents' && call.method === 'POST',
    )
    const body = JSON.parse(launchCall?.body ?? '{}')
    expect(body.input).toBe('')
    expect(body.expectedName).toBe(PREVIEW.name)
    expect(body).not.toHaveProperty('quickTitle')
    expect(body).not.toHaveProperty('workspace')
  })

  // P38 / S1: App creates a terminal and starts in one call. A later Tab
  // observation failure cannot prove that the harness never started.
  it.each([
    ['started', 'harness 已启动'], ['unknown', 'harness 启动未确认'],
  ])('AH21 AH33 宿主无法返回目标时保留启动证据 %s', async (harnessStartOutcome, expected) => {
    const user = userEvent.setup()
    mockLaunchFailure(launch('failed', { harnessStartOutcome, inputOutcome: 'not-submitted',
      failure: { stage: 'tab', code: 'herdr-unavailable', message: '无法确认终端位置。' } }))
    render(<App />)
    const dialog = within(await submitLaunch(user))
    expect(await dialog.findByTestId('agent-launch-failure')).toHaveTextContent('检查终端')
    expect(dialog.getByTestId('agent-result')).toHaveTextContent(expected)
    expect(dialog.getByTestId('agent-launch-failure')).not.toHaveTextContent(/没有继续启动|未启动/)
  })

  it('AH21 AH33 显示已启动但未确认接入，不宣称发起成功', async () => {
    const user = userEvent.setup()
    mockLaunchFailure(launch('failed', {
      harnessStartOutcome: 'started',
      inputOutcome: 'not-submitted',
      failure: { stage: 'start', code: 'herdr-timeout', message: '未收到 Agent 接入确认。' },
    }))

    render(<App />)
    const dialog = within(await submitLaunch(user))
    // Page + HTTP seam (P45): a terminal alone cannot establish either fact.
    expect(await dialog.findByTestId('agent-launch-failure')).toHaveTextContent('初始指示尚未提交；不会自动重发')
    const facts = within(dialog.getByTestId('agent-result'))
    expect(facts.getByText('harness 已启动', { exact: true })).toBeVisible()
    expect(facts.getByText('Agent 接入未确认', { exact: true })).toBeVisible()
    expect(facts.getByText('初始指示未提交', { exact: true })).toBeVisible()
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
  })

  it.each([false, true])('AH07 手动重新投递只向原发起提交一次，成功时加入 viewer，提前关闭：%s', async dismissed => {
    const user = userEvent.setup()
    const pending = Promise.withResolvers<Response>()
    const { calls } = mockLaunchFailure(launch('failed', {
      agentId: 'connected', harnessStartOutcome: 'started', inputOutcome: 'rejected', canResend: true,
      progress: { nativeIdentity: true, registered: true, admitted: true, inputReady: true, inputRequired: true,
        retryCount: 3, lastError: '接收端暂时无法接受输入' },
      failure: { stage: 'submit', code: 'initial-input-rejected', message: '原始投递被拒绝' },
    }), () => pending.promise)
    render(<App />)
    const dialog = within(await submitLaunch(user))
    const resend = await dialog.findByRole('button', { name: '重新投递初始指示' })
    const failure = dialog.getByTestId('agent-launch-failure').textContent
    const progress = dialog.getByLabelText('发起进度')
    expect(progress).toHaveTextContent('已重试 3 次')
    expect(progress).toHaveTextContent('最近失败：接收端暂时无法接受输入')
    expect(progress).not.toHaveTextContent('正在重试')
    expect(calls.filter(call => call.url.endsWith('/resend'))).toEqual([])
    await user.click(resend)
    expect(resend).toBeDisabled()
    expect(dialog.getByRole('status')).toHaveTextContent('正在重新投递')
    await user.click(resend)
    expect(dialog.getByTestId('agent-launch-failure').textContent).toBe(failure)
    expect(progress).toHaveTextContent('初始指示被拒绝')
    expect(dialog.getByTestId('agent-launch-submit')).toBeDisabled()
    if (dismissed) await user.click(dialog.getByTestId('agent-launch-close'))
    await act(() => pending.resolve(jsonResponse(200, { status: 'submitted' })))
    if (dismissed) {
      await screen.findByRole('tab', { name: 'viewer' })
      expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
      await clickMainTab(user, 'viewer')
    }
    await expectViewerSession('omp')
    const reopened = within(await openDialog(user, 0))
    await reopened.findByText(PREVIEW.name)
    expect(reopened.queryByRole('button', { name: '重新投递初始指示' })).toBeNull()
    expect(reopened.queryByText(/重新投递：/)).toBeNull()
    expect(calls.filter(call => call.url.endsWith('/resend'))).toEqual([
      { url: '/api/agents/bc-1/resend', method: 'POST', body: null },
    ])
    expect(calls.filter(call => call.url === '/api/agents')).toHaveLength(1)
  })

  it.each([
    ['rejected', '重新投递：接收端已拒绝'],
    ['unavailable', '重新投递：原接收端不可用'],
    ['unknown', '重新投递结果未确认，可能已发送'],
    ['malformed', '重新投递结果未确认，可能已发送'],
    ['offline', '重新投递结果未确认，可能已发送'],
  ])('AH07 手动重新投递 %s 保留原始风险提示，只有再次点击才再投递', async (status, message) => {
    const user = userEvent.setup()
    const { calls } = mockLaunchFailure(launch('failed', {
      agentId: 'connected', harnessStartOutcome: 'started', inputOutcome: 'unknown', canResend: true,
      failure: { stage: 'submit', code: 'herdr-timeout', message: '原始回执丢失' },
    }), () => status === 'offline' ? Promise.reject(new TypeError('offline')) : jsonResponse(200, { status }))
    render(<App />)
    const dialog = within(await submitLaunch(user))
    const resend = await dialog.findByRole('button', { name: '重新投递初始指示' })
    await user.click(resend)
    expect(dialog.getByRole('status')).toHaveTextContent(message)
    expect(dialog.getByTestId('agent-launch-failure')).toHaveTextContent('可能已发送')
    expect(calls.filter(call => call.url.endsWith('/resend'))).toHaveLength(1)
    await user.click(resend)
    expect(calls.filter(call => call.url.endsWith('/resend'))).toHaveLength(2)
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
    await user.click(dialog.getByTestId('agent-launch-close'))
    expect(screen.queryByRole('tab', { name: 'viewer' })).toBeNull()
  })

  it('AH07 AH13 接入后明确拒绝初始 Skill，说明原因且不会自动重发', async () => {
    const user = userEvent.setup()
    mockLaunchFailure(
      launch('failed', {
        agentId: 'connected', harnessStartOutcome: 'started', inputOutcome: 'rejected',
        failure: {
          stage: 'submit',
          code: 'initial-input-rejected',
          message: '缺少 Skill 授权',
        },
      }),
    )

    render(<App />)
    const dialog = await submitLaunch(user)

    const failure = await within(dialog).findByTestId('agent-launch-failure')
    expect(failure).toHaveTextContent('提交初始指示')
    expect(failure).toHaveTextContent('缺少 Skill 授权')
    expect(failure).toHaveTextContent('不会自动重发')
    expect(within(dialog).getByTestId('agent-result')).toHaveTextContent('初始指示被拒绝')
    expect(failure).not.toHaveTextContent('投递结果未确认')
    expect(within(dialog).queryByRole('button', { name: '重新投递初始指示' })).toBeNull()
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
  })

  it('AH07 AH13 投递超时，不宣称未发送或发起成功', async () => {
    const user = userEvent.setup()
    mockLaunchFailure(
      launch('failed', {
        inputOutcome: 'unknown',
        failure: {
          stage: 'submit',
          code: 'herdr-timeout',
          message:
            'harness 已就绪；初始指示的投递结果未确认，不能据此断定未发送。Tab、Pane 与 harness 已保留。',
        },
      }),
    )

    render(<App />)
    const dialog = await submitLaunch(user)

    const failure = await within(dialog).findByTestId('agent-launch-failure')
    expect(failure).toHaveTextContent('提交初始指示')
    expect(failure).toHaveTextContent(
      '现场已存在：harness 已就绪；初始指示的投递结果未确认，可能已发送；不会自动重发。',
    )
    expect(failure).not.toHaveTextContent('确定未发送')
    expect(within(dialog).getByTestId('agent-result')).not.toHaveTextContent('Herdr Pane')
    expect(screen.getByTestId('tab-files')).toHaveAttribute('aria-selected', 'true')
  })
})
