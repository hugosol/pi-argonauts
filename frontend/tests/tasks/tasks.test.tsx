import { act, render, screen, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dockRegistry } from '../support/dockRegistry'

import App from '../../src/app/App'
import { clickMainTab } from '../support/navigation'
import { TasksPanel } from '../../src/tasks/TasksPanel'
import { pickLaunchOption } from '../support/agentLaunch'

/** 一个只提供客户端真正用到的成员的 JSON 答复。 */
function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

type RecordedCall = { url: string; method: string; body: string | null }

/** 记录 Task 请求并按用例给定的答复返回。 */
function mockTaskFetch(
  reply: (url: string, method: string, body: string | null) => Promise<Response> | Response,
  loadDocks: () => Promise<Response> | Response = () => jsonResponse(200, dockRegistry()),
  loadBehaviors: () => Promise<Response> | Response = () => jsonResponse(200, { behaviors: [] }),
) {
  const calls: RecordedCall[] = []
  const loadBackgrounds = vi.fn(() => jsonResponse(200, { backgrounds: [], issues: [] }))
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/task-backgrounds' && method === 'GET') return loadBackgrounds()
    const body = typeof init?.body === 'string' ? init.body : null
    calls.push({ url, method, body })
    if (url === '/api/agents/console' && method === 'GET') return jsonResponse(200, { agents: [] })
    if (url === '/api/scheduler/behaviors') return loadBehaviors()
    if (url === '/api/services' && method === 'GET') return jsonResponse(200, { services: [] })
    return url === '/api/docks' && method === 'GET' ? loadDocks() : reply(url, method, body)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, loadBackgrounds }
}

/** 页面从后端读取的固定选项：与目标 harness 源码中的能力事实一致。 */
const OPTIONS = {
  harnesses: ['omp', 'pi'],
  models: ['default', 'gpt-6.1-sol', 'deepseek-flash'],
  thinking: {
    omp: {
      default: [],
      'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
      'deepseek-flash': ['low', 'high', 'max'],
    },
    pi: {
      default: [],
      'gpt-6.1-sol': ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      'deepseek-flash': ['off', 'low', 'high', 'max'],
    },
  },
  skills: ['teach', 'code-review'],
}

const TASK = {
  id: 'tpl-review', name: '审查',
  harness: 'omp', taskType: 'normal', model: 'default', thinking: 'default', skill: null, prompt: '',
}
const SECOND_TASK = { ...TASK, id: 'tpl-release', name: '发布', defaultDock: 'test/beta' }
const REGISTERED_DOCKS = [
  { id: 'test/alpha', path: 'C:\\work\\alpha' },
  { id: 'test/beta', path: 'C:\\work\\beta' },
  { id: 'test/gamma', path: 'C:\\work\\gamma' },
]

it('Task 定义异常列出文件原因及重号的每个来源，不受搜索和视图切换影响', async () => {
  const user = userEvent.setup()
  const sources = [
    { name: '根定义', path: 'tasks.json', index: 0 },
    { name: '随包定义', path: 'bundle/tasks.json', index: 2 },
    { name: '同文件重号', path: 'bundle/tasks.json', index: 3 },
  ]
  const issues = [
    { code: 'tasks-corrupt', path: 'broken/tasks.json', message: '第 3 行无效' },
    { code: 'tasks-unreadable', path: 'locked/tasks.json', message: '拒绝访问' },
    { code: 'task-id-conflict', id: 'duplicate', sources },
  ]
  mockTaskFetch(() => jsonResponse(200, { tasks: [TASK], options: OPTIONS, issues }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  const summary = await screen.findByText('Task 定义异常', { selector: 'summary' })
  const panel = within(summary.closest('details')!)
  expect(panel.queryByRole('button', { name: /重读|重新读取/ })).not.toBeInTheDocument()
  expect(panel.getByText('broken/tasks.json').closest('li')).toHaveTextContent(/文件损坏.*第 3 行无效/)
  expect(panel.getByText('locked/tasks.json').closest('li')).toHaveTextContent(/无法读取.*拒绝访问/)
  const conflict = within(panel.getByText('duplicate').closest('li')!)
  expect(conflict.getByText('Task ID 冲突')).toBeVisible()
  for (const source of sources) {
    expect(conflict.getByText(source.name).nextElementSibling).toHaveTextContent(`${source.path} · 第 ${source.index + 1} 项`)
  }

  await user.type(screen.getByRole('searchbox', { name: '搜索 Task' }), '无匹配')
  await user.click(screen.getByRole('button', { name: '切换到列表视图' }))
  expect(screen.getByText(/没有匹配的 Task/)).toBeVisible()
  expect(screen.getByText('拒绝访问')).toBeVisible()
  await user.click(summary)
  await user.click(screen.getByRole('button', { name: '切换到卡片视图' }))
  expect(screen.getByText('拒绝访问')).not.toBeVisible()
  await user.click(summary)
  expect(screen.getByText('拒绝访问')).toBeVisible()
})

it('没有可用 Task 时仍显示定义异常，重新进入后按最新列表移除或恢复提示', async () => {
  const failure = { code: 'tasks-corrupt', path: 'tasks.json', message: '格式无效' }
  let issues = [failure]
  mockTaskFetch(() => jsonResponse(200, { tasks: [], options: OPTIONS, issues }))
  const props = { active: true, editRequest: null, onEditRequestHandled: () => {} }
  const { rerender } = render(<TasksPanel {...props} />)
  expect(await screen.findByText('暂无可用的 Task。')).toBeVisible()
  await userEvent.setup().click(screen.getByText('Task 定义异常'))
  expect(screen.getByText('格式无效')).not.toBeVisible()

  issues = []
  rerender(<TasksPanel {...props} active={false} />)
  rerender(<TasksPanel {...props} />)
  expect(await screen.findByText('尚未保存任何 Task。')).toBeVisible()
  expect(screen.queryByText('Task 定义异常')).not.toBeInTheDocument()

  issues = [failure]
  rerender(<TasksPanel {...props} active={false} />)
  rerender(<TasksPanel {...props} />)
  expect(await screen.findByText('格式无效')).toBeVisible()
})

it('Task 可见性筛选与按钮一致，详情跳转取消筛选，重新进入恢复默认', async () => {
  const user = userEvent.setup()
  const tasks = [TASK, SECOND_TASK]
  mockTaskFetch(url => url === '/api/tasks'
    ? jsonResponse(200, { tasks, options: OPTIONS }) : jsonResponse(404, {}), undefined,
    () => jsonResponse(200, { behaviors: [{
      id: 'hidden', name: 'hidden', task_id: TASK.id, visible: false,
      when: '', description: '', input_rule: '', output_rule: '',
    }] }))
  const props = { active: true, editRequest: null, onEditRequestHandled: () => {} }
  const { rerender } = render(<TasksPanel {...props} />)
  const toggle = await screen.findByRole('button', { name: '仅显示 visible Task' })
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await screen.findByRole('heading', { name: SECOND_TASK.name })
  expect(screen.queryByRole('heading', { name: TASK.name })).not.toBeInTheDocument()
  await user.click(toggle)
  const hidden = (await screen.findByRole('heading', { name: TASK.name })).closest('li')!
  expect(within(hidden).queryByTestId('task-launch-agent')).not.toBeInTheDocument()
  expect(within(hidden).getByTestId('task-edit')).toBeEnabled()
  expect(within(hidden).getByTestId('task-delete')).toBeEnabled()
  await user.click(toggle)
  await user.type(screen.getByRole('searchbox', { name: '搜索 Task' }), SECOND_TASK.name)
  rerender(<TasksPanel {...props} detailRequest={{ id: TASK.id }} />)
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'))
  expect(screen.getByRole('searchbox', { name: '搜索 Task' })).toHaveValue('')
  await screen.findByRole('button', { name: '切换到卡片视图' })
  const target = (await screen.findByRole('heading', { name: TASK.name })).closest('li')!
  await vi.waitFor(() => expect(target.querySelector('details')).toHaveAttribute('open'))
  expect(within(target).queryByTestId('task-launch-agent')).not.toBeInTheDocument()
  rerender(<TasksPanel {...props} active={false} />)
  rerender(<TasksPanel {...props} />)
  await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'))
  await screen.findByRole('heading', { name: SECOND_TASK.name })
  expect(screen.getByRole('button', { name: '切换到列表视图' })).toBeEnabled()
  expect(screen.queryByRole('heading', { name: TASK.name })).not.toBeInTheDocument()
})

it.each([
  { action: '编辑', dialog: '编辑 Task' },
  { action: '删除', dialog: '是否删除 Task「审查」？' },
  { action: 'group：审查（未分组）', dialog: '审查 · group' },
])('可发起 Agent 的 Task 卡片点击「$action」只打开管理弹窗', async ({ action, dialog }) => {
  const user = userEvent.setup()
  mockTaskFetch(() => jsonResponse(200, { tasks: [TASK], options: OPTIONS }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  const card = (await screen.findByRole('button', { name: '发起 Agent：审查' })).closest('li')!
  await user.hover(card)
  await user.click(within(card).getByRole('button', { name: action }))
  expect(await screen.findByRole('dialog', { name: dialog })).toBeVisible()
  expect(screen.queryByTestId('agent-launch-dialog')).not.toBeInTheDocument()
})

it('manager 卡片不提供独立 Agent 入口，仍可管理并打开编辑器', async () => {
  const user = userEvent.setup()
  const manager = { ...TASK, id: 'manager', name: '流程管理', harness: 'pi-durable', taskType: 'manager', cardStyle: { front: 'forest' } }
  const options = { ...OPTIONS, harnesses: [...OPTIONS.harnesses, 'pi-durable'],
    thinking: { ...OPTIONS.thinking, 'pi-durable': { default: [] } } }
  mockTaskFetch(() => jsonResponse(200, { tasks: [TASK, manager], options }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  await screen.findByRole('button', { name: '发起 Agent：审查' })
  const card = screen.getByRole('heading', { name: manager.name }).closest('li')!
  expect(card.querySelector('.task-card__front')).toHaveAttribute('data-style', 'forest')
  expect(card).toHaveTextContent('不可发起')
  await user.hover(card)
  const actions = within(card)
  expect(actions.queryByRole('button', { name: /发起 Agent/ })).not.toBeInTheDocument()
  expect(actions.getByRole('button', { name: /group：流程管理/ })).toBeEnabled()
  expect(actions.getByRole('button', { name: '删除' })).toBeEnabled()
  await user.click(actions.getByRole('button', { name: '编辑' }))
  const editor = within(await screen.findByRole('dialog', { name: '编辑 Task' }))
  expect(editor.getByTestId('task-type')).toHaveValue('manager')
})

it('只有未关联的普通 Task 能创建 Behavior，关联冲突和管理角色不能发起创建', async () => {
  const user = userEvent.setup()
  const roles = ['manager', 'chief'].map(taskType => ({ ...TASK, id: taskType, name: taskType, taskType, harness: 'pi-durable' }))
  const options = { ...OPTIONS, harnesses: [...OPTIONS.harnesses, 'pi-durable'],
    thinking: { ...OPTIONS.thinking, 'pi-durable': { default: [] } } }
  const behaviors = ['one', 'two'].map(id => ({ id, name: id, task_id: SECOND_TASK.id, visible: true,
    when: '', description: '', input_rule: '', output_rule: '' }))
  mockTaskFetch(() => jsonResponse(200, { tasks: [TASK, SECOND_TASK, ...roles], options }), undefined, () => jsonResponse(200, { behaviors }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} onNavigate={vi.fn()} />)
  await user.click(await screen.findByRole('button', { name: '切换到列表视图' }))
  expect(await screen.findByRole('button', { name: '关联冲突' })).toBeDisabled()
  const action = (name: string) => within(screen.getByRole('heading', { name }).closest('li')!).getByRole('button', { name: '无关联 Behavior' })
  expect(action(TASK.name)).toBeEnabled()
  for (const role of roles) expect(action(role.name)).toBeDisabled()
})

it('重新加载定义在返回 Task 后才完成时，更新可选 Suite 并保留默认引用', async () => {
  const user = userEvent.setup()
  const task = { ...TASK, suite: 'shared' }
  const suite = { suiteType: 'feature', id: 'shared', name: '共享工具', harness: 'omp', skills: [], extensions: ['tools/shared.ts'], bricks: ['tools'] }
  const errors = [{ id: 'shared', message: '缺少 tools' }]
  const reload = Promise.withResolvers<Response>()
  let repaired = false
  const { calls } = mockTaskFetch((url, method) => {
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [task], options: { ...OPTIONS, suites: repaired ? [suite] : [] } })
    if (url === '/api/suite-definitions/issues') return jsonResponse(200, { suites: repaired ? [] : errors, bricks: [] })
    if (url === '/api/suites') return jsonResponse(200, { suites: [], errors })
    if (url === '/api/suite-definitions/reload' && method === 'POST') return reload.promise
    return jsonResponse(404, {})
  })
  render(<App />)
  await user.click(await screen.findByRole('button', { name: '切换到列表视图' }))
  expect(await screen.findByRole('button', { name: '发起 Agent' })).toBeEnabled()
  expect(screen.getByText(/Suite「shared」不存在或配置有误/)).toBeVisible()
  await clickMainTab(user, 'suite')
  await user.click(await screen.findByRole('button', { name: '重新加载定义' }))
  await clickMainTab(user, 'task')
  expect(await screen.findByText(/Suite「shared」不存在或配置有误/)).toBeVisible()
  await act(async () => {
    repaired = true
    reload.resolve(jsonResponse(200, { suites: [suite], errors: [] }))
  })
  expect((await screen.findAllByText('共享工具 · OMP · shared'))[0]).toBeVisible()
  expect(screen.queryByText(/Suite「shared」不存在或配置有误/)).toBeNull()
  expect(calls.filter(call => call.url.startsWith('/api/tasks') && call.method !== 'GET')).toEqual([])
})

it('从创建 Behavior 窗口去管理 Task 后，另一条快捷发起不沿用之前的目标或要求', async () => {
  const user = userEvent.setup()
  const fields = ['target_type', 'target_ref']
  mockTaskFetch(url => {
    if (url === '/api/tasks') return jsonResponse(200, { tasks: [TASK, SECOND_TASK], options: OPTIONS })
    if (url === '/api/scheduler/maps') return jsonResponse(200, { files: ['create-behavior-v2.json'] })
    const rules = {
      variables: fields.map(id => ({ id })),
      inputs: Object.fromEntries(fields.map(variable => [variable, { variable, mode: 'text', required: true }])),
    }
    const map = { title: '创建Behavior-V2', description: '', nodes: {}, ...rules }
    if (url === '/api/scheduler/maps/create-behavior-v2.json') return jsonResponse(200, map)
    if (url === '/api/scheduler/maps/create-behavior-v2.json/inputs') return jsonResponse(200, {
      ...rules, revision: { file: 'create-behavior-v2.json', original: JSON.stringify(map) },
    })
    return jsonResponse(404, { message: '未知请求' })
  })
  render(<App />)
  await clickMainTab(user, 'task')
  await user.click(await screen.findByRole('button', { name: '切换到列表视图' }))
  async function launchFor(name: string) {
    const row = (await screen.findByRole('heading', { name })).closest('li')!
    await user.click(await within(row).findByRole('button', { name: '无关联 Behavior' }))
    return within(await screen.findByRole('dialog', { name: '发起 Map · 创建Behavior-V2' }))
  }
  const first = await launchFor(TASK.name)
  expect(await first.findByLabelText('文本输入 target_ref')).toHaveValue(TASK.id)
  await user.type(first.getByLabelText('本次要求'), '只读审查')
  await user.click(await first.findByRole('button', { name: '管理 Task' }))
  const second = await launchFor(SECOND_TASK.name)
  expect(await second.findByLabelText('文本输入 target_ref')).toHaveValue(SECOND_TASK.id)
  expect(second.getByLabelText('本次要求')).toHaveValue('')
})

it('切换 Task 视图保留搜索、Harness、可见性和分组折叠状态', async () => {
  const user = userEvent.setup()
  const tasks = [{ ...TASK, group: '开发' }, { ...SECOND_TASK, group: '发布' }, { ...TASK, id: 'pi-review', harness: 'pi', name: '代码审查' }]
  mockTaskFetch(() => jsonResponse(200, { tasks, options: OPTIONS }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  expect((await screen.findByTitle('第 2 幕')).closest('summary')).toHaveTextContent('开发')
  await user.type(screen.getByRole('searchbox', { name: '搜索 Task' }), '审查')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Harness' }), 'omp')
  await user.click(screen.getByRole('button', { name: '仅显示 visible Task' }))
  await user.click(screen.getByTitle('第 2 幕').closest('summary')!)

  for (const name of ['切换到列表视图', '切换到卡片视图']) {
    await user.click(screen.getByRole('button', { name }))
    expect(screen.getByRole('searchbox', { name: '搜索 Task' })).toHaveValue('审查')
    expect(screen.getByRole('combobox', { name: 'Harness' })).toHaveValue('omp')
    expect(screen.getByRole('button', { name: '仅显示 visible Task' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('显示 1 / 3 个 Task')).toBeVisible()
    const chapter = screen.getByTitle('第 2 幕').closest('summary')!
    expect(chapter).toHaveTextContent('开发')
    expect(chapter.closest('details')).not.toHaveAttribute('open')
  }
  await user.click(screen.getByTitle('第 2 幕').closest('summary')!)
  expect(screen.getByRole('button', { name: '发起 Agent：审查' })).toBeEnabled()
})

it('组合搜索、Harness 和可见性后可用键盘清除空结果，且不开放隐藏 Task 的发起入口', async () => {
  const user = userEvent.setup()
  const review = { ...TASK, id: 'pi-review', harness: 'pi', name: '代码审查' }
  mockTaskFetch(() => jsonResponse(200, { tasks: [TASK, SECOND_TASK, review], options: OPTIONS }), undefined,
    () => jsonResponse(200, { behaviors: [{
      id: 'hidden', name: 'hidden', task_id: TASK.id, visible: false,
      when: '', description: '', input_rule: '', output_rule: '',
    }] }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  await screen.findByRole('heading', { name: review.name })
  const query = screen.getByRole('searchbox', { name: '搜索 Task' })
  const harness = screen.getByRole('combobox', { name: 'Harness' })
  const toggle = screen.getByRole('button', { name: '仅显示 visible Task' })
  await user.type(query, TASK.name)
  expect(screen.getByText('显示 1 / 3 个 Task')).toBeVisible()
  await user.selectOptions(harness, 'omp')
  expect(screen.getByText('显示 0 / 3 个 Task')).toBeVisible()
  expect(screen.getByText(/没有匹配的 Task/)).toBeVisible()
  expect(screen.queryByTestId('task-empty')).not.toBeInTheDocument()
  await user.tab()
  expect(toggle).toHaveFocus()
  await user.tab()
  expect(screen.getByRole('button', { name: '清除筛选' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(toggle).toHaveFocus()
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(query).toHaveValue('')
  expect(harness).toHaveValue('all')
  expect(screen.getByText('显示 3 / 3 个 Task')).toBeVisible()
  expect(screen.queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument()
  const hidden = screen.getByRole('heading', { name: TASK.name }).closest('li')!
  expect(within(hidden).queryByTestId('task-launch-agent')).not.toBeInTheDocument()
})

it('改名和分组失败在原位提示，删除失败则在列表外提示并保留原 Task', async () => {
  const user = userEvent.setup()
  mockTaskFetch((_, method) => method === 'GET'
    ? jsonResponse(200, { tasks: [TASK], options: OPTIONS })
    : jsonResponse(500, { code: 'tasks-write-failed', message: '磁盘不可写' }))
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  await user.click(await screen.findByRole('button', { name: '切换到列表视图' }))
  const row = within(await screen.findByTestId('task-item'))
  await user.click(row.getByRole('button', { name: '修改Task 名称' }))
  await user.keyboard('改名{Enter}')
  expect(await row.findByRole('alert')).toHaveTextContent('磁盘不可写')
  expect(screen.queryByTestId('task-feedback')).toBeNull()
  await user.click(row.getByRole('button', { name: /group：审查/ }))
  const group = within(screen.getByRole('dialog'))
  await user.type(group.getByLabelText('新组名'), '开发{Enter}')
  expect(await group.findByRole('alert')).toHaveTextContent('磁盘不可写')
  expect(screen.queryByTestId('task-feedback')).toBeNull()
  await user.click(group.getByRole('button', { name: '取消' }))
  await user.click(row.getByTestId('task-delete'))
  await user.click(screen.getByTestId('task-delete-confirm'))
  expect(await screen.findByTestId('task-feedback')).toHaveTextContent('磁盘不可写')
  expect(row.getByRole('heading')).toHaveTextContent(TASK.name)
})

it('从 Task 卡片直接调整分组只提交一次，等待回执时禁用操作', async () => {
  const user = userEvent.setup()
  const { promise: pending, resolve: resolveGroup } = Promise.withResolvers<Response>()
  const { calls } = mockTaskFetch((url, method) => {
    if (method === 'PATCH') return pending
    return url === '/api/tasks' ? jsonResponse(200, { tasks: [TASK], options: OPTIONS }) : jsonResponse(404, {})
  })
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  const card = await screen.findByTestId('task-item')
  await user.hover(card)
  await user.click(within(card).getByRole('button', { name: 'group：审查（未分组）' }))
  const group = within(screen.getByRole('dialog', { name: '审查 · group' }))
  await user.type(group.getByLabelText('新组名'), '开发{Enter}')
  expect(group.getByRole('button', { name: '保存新组名' })).toBeDisabled()
  expect(group.getByRole('button', { name: '取消' })).toBeDisabled()
  expect(calls.filter(call => call.method !== 'GET')).toEqual([
    { method: 'PATCH', url: `/api/tasks/${TASK.id}/group`, body: JSON.stringify({ group: '开发' }) },
  ])
  await act(async () => resolveGroup(jsonResponse(200, { tasks: [{ ...TASK, group: '开发' }], options: OPTIONS })))
  expect(screen.queryByLabelText('新组名')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'group：审查（开发）' })).toBeEnabled()
  expect(screen.getByTestId('task-feedback')).toHaveTextContent('已将「审查」移至「开发」')
})

it('编辑时取消新建分组还原所选组，取消 Task 丢弃草稿，移出原组随其他字段一并保存', async () => {
  const user = userEvent.setup()
  const other = { ...SECOND_TASK, group: '发布' }
  let current: typeof TASK & { group: string | null } = { ...TASK, group: '开发' }
  const { calls } = mockTaskFetch((url, method) => {
    if (url === '/api/tasks' && method === 'GET') return jsonResponse(200, { tasks: [current, other], options: OPTIONS })
    if (url === '/api/tasks/tpl-review' && method === 'PUT') {
      current = { ...TASK, name: '审查修订', group: null }
      return jsonResponse(200, { tasks: [current, other], options: OPTIONS })
    }
    return jsonResponse(404, {})
  })
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  await user.click(await screen.findByRole('button', { name: '切换到列表视图' }))
  async function edit() {
    const row = (await screen.findByRole('heading', { name: TASK.name })).closest('li')!
    await user.click(within(row).getByRole('button', { name: '编辑' }))
    return within(await screen.findByRole('dialog', { name: '编辑 Task' }))
  }
  const draft = await edit()
  await user.type(draft.getByTestId('task-name'), '草稿')
  await user.selectOptions(draft.getByRole('combobox', { name: '分组' }), '发布')
  await user.click(draft.getByRole('button', { name: '新建分组' }))
  await user.type(draft.getByRole('textbox', { name: '新组名' }), '验收')
  await user.click(draft.getByRole('button', { name: '取消新建' }))
  expect(draft.getByRole('combobox', { name: '分组' })).toHaveValue('发布')
  expect(draft.getByTestId('task-name')).toHaveValue('审查草稿')
  await user.click(draft.getByTestId('task-cancel'))
  expect(screen.queryByTestId('task-dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'group：审查（开发）' })).toBeEnabled()

  const editor = await edit()
  expect(editor.getByTestId('task-name')).toHaveValue(TASK.name)
  const group = editor.getByRole('combobox', { name: '分组' })
  expect(group).toHaveValue('开发')
  await user.selectOptions(group, '')
  await user.type(editor.getByTestId('task-name'), '修订')
  expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  await user.click(editor.getByTestId('save-task'))
  expect(await screen.findByRole('button', { name: 'group：审查修订（未分组）' })).toBeEnabled()
  expect(calls.filter(call => call.method !== 'GET').map(call => ({ ...call, body: JSON.parse(call.body!) }))).toEqual([{
    url: '/api/tasks/tpl-review', method: 'PUT', body: {
      name: '审查修订', group: null, harness: 'omp', taskType: 'normal', model: 'default', thinking: 'default',
      skill: null, prompt: '', suite: null, defaultDock: null,
    },
  }])
})

it('Behavior 关联未读到或读取失败时不显示发起按钮，仍可取消筛选管理 Task', async () => {
  const user = userEvent.setup()
  let settle!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { settle = resolve })
  mockTaskFetch(url => url === '/api/tasks'
    ? jsonResponse(200, { tasks: [TASK], options: OPTIONS }) : jsonResponse(404, {}), undefined, () => pending)
  render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
  const toggle = await screen.findByRole('button', { name: '仅显示 visible Task' })
  expect(await screen.findByText('正在读取关联 Behavior……')).toBeVisible()
  expect(screen.queryByTestId('task-launch-agent')).not.toBeInTheDocument()
  await user.click(toggle)
  expect(await screen.findByRole('heading', { name: TASK.name })).toBeVisible()
  expect(screen.getByTestId('task-edit')).toBeEnabled()
  expect(screen.queryByTestId('task-launch-agent')).not.toBeInTheDocument()
  await act(async () => settle(jsonResponse(503, { message: 'Behavior 不可用' })))
  expect(await screen.findByTestId('task-behavior-error')).toHaveTextContent('Behavior 不可用')
  expect(screen.queryByTestId('task-launch-agent')).not.toBeInTheDocument()
})

async function openTaskLaunch(
  user: UserEvent,
  preference: { defaultDock?: string | null },
  delayed?: 'tasks' | 'docks',
) {
  const tasks = [{ ...TASK, ...preference }, SECOND_TASK]
  const tasksReply = jsonResponse(200, { tasks, options: OPTIONS })
  const docksReply = jsonResponse(200, dockRegistry(REGISTERED_DOCKS))
  let settle!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { settle = resolve })
  let listLoaded = false
  const { calls } = mockTaskFetch((url, method, body) => {
    if (url === '/api/tasks' && method === 'GET') {
      if (listLoaded && delayed === 'tasks') return pending
      listLoaded = true
      return tasksReply
    }
    if (url === '/api/agents/preview' && method === 'POST') {
      const { dock, taskId } = JSON.parse(body!) as { dock: string; taskId: string }
      const task = tasks.find(entry => entry.id === taskId)!
      const dockName = dock.split('/').at(-1)
      return jsonResponse(200, {
        agentNo: 'a7f3c2', taskName: task.name, dockName,
        name: `[${task.name}] ${dockName} · a7f3c2`, dock, taskId, harness: task.harness,
      })
    }
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  }, () => delayed === 'docks' ? pending : docksReply)

  render(<App />)
  await clickMainTab(user, 'task')
  await user.click(await screen.findByRole('button', { name: `发起 Agent：${TASK.name}` }))
  const dialog = within(screen.getByTestId('agent-launch-dialog'))
  return { dialog, calls, release: () => settle(delayed === 'tasks' ? tasksReply : docksReply) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Task 全局 Cutover 设置', () => {
  const options = {
    ...OPTIONS,
    labels: { models: { 'gpt-6.1-sol': 'Sol', 'deepseek-flash': 'Flash' } },
    cutoverThinking: { 'gpt-6.1-sol': ['medium'], 'deepseek-flash': ['low', 'high'] },
  }

  it('打开时读取其他设备关闭后保留的选择，只允许共同支持的明确组合', async () => {
    const user = userEvent.setup()
    let cutover: { enabled: boolean; model: string; thinking: string } | undefined
    const { calls } = mockTaskFetch((url, method, body) => {
      if (url === '/api/settings/model-cutover' && method === 'PUT') cutover = JSON.parse(body!)
      return jsonResponse(200, { tasks: [], options: { ...options, cutover } })
    })
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    await screen.findByText('尚未保存任何 Task。')
    cutover = { enabled: false, model: 'gpt-6.1-sol', thinking: 'medium' }
    await user.click(screen.getByRole('button', { name: 'Cutover' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Cutover 设置' }))
    const model = await dialog.findByLabelText('模型')
    const thinking = dialog.getByLabelText('思考级别')
    const save = dialog.getByRole('button', { name: '开启 Cutover' })
    expect(model).toHaveDisplayValue('Sol')
    expect(thinking).toHaveValue('medium')
    expect(dialog.queryByRole('button', { name: '关闭 Cutover' })).not.toBeInTheDocument()
    await user.selectOptions(model, 'deepseek-flash')
    expect(within(model).getAllByRole('option').map(item => item.textContent)).toEqual(['请选择模型', 'Sol', 'Flash'])
    expect(within(thinking).getAllByRole('option').map(item => item.textContent)).toEqual(['请选择思考级别', 'low', 'high'])
    expect(thinking).toHaveValue('')
    expect(save).toBeDisabled()
    await user.selectOptions(thinking, 'high')
    await user.click(save)
    expect(await screen.findByRole('button', { name: 'Cutover · Flash · high' })).toBeVisible()
    expect(calls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body!))).toEqual([
      { enabled: true, model: 'deepseek-flash', thinking: 'high' },
    ])
  })

  it('设置失效且没有可选组合时，仍可关闭并保留原模型与思考级别', async () => {
    const user = userEvent.setup()
    const saved = { enabled: true, model: 'removed', thinking: 'high', error: '模型已移除' }
    const { calls } = mockTaskFetch((url, method, body) => {
      const cutover = url === '/api/settings/model-cutover' && method === 'PUT' ? JSON.parse(body!) : saved
      return jsonResponse(200, { tasks: [], options: { ...options, cutover, cutoverThinking: {} } })
    })
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    await user.click(await screen.findByRole('button', { name: /Cutover.*removed.*异常/ }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('模型已移除')
    expect(dialog.getByRole('button', { name: '保存修改' })).toBeDisabled()
    await user.click(dialog.getByRole('button', { name: '关闭 Cutover' }))
    expect(await screen.findByRole('button', { name: 'Cutover' })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(JSON.parse(calls.find(call => call.method === 'PUT')!.body!)).toEqual({ enabled: false, model: 'removed', thinking: 'high' })
  })

  it('保存被拒绝或回执损坏时保留草稿，不把未确认的选择显示为已开启', async () => {
    const user = userEvent.setup()
    let response = jsonResponse(400, { code: 'invalid-cutover', message: '所选思考级别已不可用' })
    mockTaskFetch((_, method) => method === 'PUT' ? response : jsonResponse(200, { tasks: [], options }))
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    await screen.findByText('尚未保存任何 Task。')
    const open = screen.getByRole('button', { name: 'Cutover' })
    await user.click(open)
    const dialog = within(await screen.findByRole('dialog'))
    const save = await dialog.findByRole('button', { name: '开启 Cutover' })
    expect(save).toBeDisabled()
    await user.selectOptions(dialog.getByLabelText('模型'), 'gpt-6.1-sol')
    await user.selectOptions(dialog.getByLabelText('思考级别'), 'medium')
    await user.click(save)
    expect(await dialog.findByRole('alert')).toHaveTextContent('所选思考级别已不可用')
    expect(dialog.getByLabelText('思考级别')).toHaveValue('medium')
    const cutover = { enabled: true, model: 'gpt-6.1-sol', thinking: 'medium' }
    response = jsonResponse(200, { tasks: [], options: { ...options, cutover, cutoverThinking: { 'gpt-6.1-sol': [null] } } })
    await user.click(save)
    expect(await dialog.findByRole('alert')).toHaveTextContent('无法确认 Cutover 保存结果')
    await user.click(dialog.getByRole('button', { name: '取消' }))
    expect(open).toHaveAccessibleName('Cutover')
  })
})

describe('从 Task 卡片发起 Agent：默认 Dock', () => {
  it.each([
    { name: 'Task 先返回', delayed: 'docks', manual: false },
    { name: 'Dock 先返回', delayed: 'tasks', manual: false },
    { name: 'Task 未返回时手动选择 Dock', delayed: 'tasks', manual: true },
  ] as const)('$name 时初始化一次且尊重手动选择', async ({ delayed, manual }) => {
    const user = userEvent.setup()
    const { dialog, calls, release } = await openTaskLaunch(user, { defaultDock: 'test/alpha' }, delayed)
    const task = dialog.getByTestId('task')
    const dock = dialog.getByTestId('agent-dock')
    if (delayed === 'tasks') {
      expect(dock).toBeEnabled()
      expect(task).toBeDisabled()
    } else {
      expect(task).toBeEnabled()
      expect(task).toHaveValue(TASK.id)
      expect(dock).toBeDisabled()
    }
    expect(dock).toHaveValue('')
    if (manual) await pickLaunchOption(user, dock, 'test/gamma')
    expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)

    await act(async () => release())

    const expectedDock = manual ? 'test/gamma' : 'test/alpha'
    expect(task).toHaveValue(TASK.id)
    expect(dock).toHaveValue(expectedDock)
    expect(dialog.getByTestId('agent-launch-submit')).toBeEnabled()
    const preview = calls.find(call => call.url === '/api/agents/preview')
    expect(JSON.parse(preview?.body ?? 'null')).toEqual({ dock: expectedDock, taskId: TASK.id, harness: 'omp', suite: null })
  })

  it.each([
    { name: '省略', preference: {} },
    { name: '为空', preference: { defaultDock: null } },
    { name: '未登记', preference: { defaultDock: 'test/retired' } },
  ])('默认 Dock $name 时留空且不提示错误', async ({ preference }) => {
    const { dialog, calls } = await openTaskLaunch(userEvent.setup(), preference)
    const dock = dialog.getByTestId('agent-dock')
    expect(dialog.getByTestId('task')).toHaveValue(TASK.id)
    expect(dock).toBeEnabled()
    expect(dock).toHaveValue('')
    expect(dialog.queryByRole('alert')).toBeNull()
    expect(dialog.getByTestId('agent-launch-submit')).toBeDisabled()
    expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)
  })

  it('Dock 未返回时切换 Task 不会在返回后选中任何默认 Dock', async () => {
    const user = userEvent.setup()
    const { dialog, calls, release } = await openTaskLaunch(user, { defaultDock: 'test/alpha' }, 'docks')
    const task = dialog.getByTestId('task')
    const dock = dialog.getByTestId('agent-dock')
    expect(dock).toBeDisabled()
    await pickLaunchOption(user, task, SECOND_TASK.id)

    await act(async () => release())

    expect(task).toHaveValue(SECOND_TASK.id)
    expect(dock).toBeEnabled()
    expect(dock).toHaveValue('')
    expect(calls.some(call => call.url === '/api/agents/preview')).toBe(false)
  })

  it('手动覆盖或清空后切换 Task 不会重选默认 Dock', async () => {
    const user = userEvent.setup()
    const { dialog, release } = await openTaskLaunch(user, { defaultDock: 'test/alpha' }, 'docks')
    const dock = dialog.getByTestId('agent-dock')
    const task = dialog.getByTestId('task')
    await act(async () => release())
    expect(dock).toHaveValue('test/alpha')

    await pickLaunchOption(user, dock, 'test/gamma')
    await pickLaunchOption(user, task, SECOND_TASK.id)
    expect(task).toHaveValue(SECOND_TASK.id)
    expect(dock).toHaveValue('test/gamma')

    await pickLaunchOption(user, dock, '')
    await pickLaunchOption(user, task, TASK.id)
    expect(task).toHaveValue(TASK.id)
    expect(dock).toHaveValue('')
    expect(dialog.getByTestId('agent-launch-submit')).toBeDisabled()
  })
})

describe('Task tab：读取与展示', () => {
  it('打开选择器重新读取背景，预览并保存背面时保留失效的正面标识', async () => {
    const user = userEvent.setup()
    const original = { ...TASK, cardStyle: { front: 'future/aurora' } }
    const { calls, loadBackgrounds } = mockTaskFetch((url, method, body) => {
      if (url === '/api/tasks' && method === 'GET') return jsonResponse(200, { tasks: [original], options: OPTIONS })
      if (url === `/api/tasks/${TASK.id}` && method === 'PUT') {
        return jsonResponse(200, { tasks: [{ id: TASK.id, ...JSON.parse(body!) }], options: OPTIONS })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    const card = await screen.findByTestId('task-item')
    expect(card.querySelector('.task-card__front')).toHaveAttribute('data-style', 'default')
    expect(within(card).getByRole('button', { name: '发起 Agent：审查' })).toBeEnabled()
    await user.hover(card)
    await user.click(within(card).getByRole('button', { name: '编辑' }))
    const editor = within(await screen.findByRole('dialog', { name: '编辑 Task' }))
    const open = editor.getByRole('button', { name: '选择卡面样式' })
    expect(editor.getByText('正面 · future/aurora（背景不可用） 背面 · 默认')).toBeVisible()
    expect(loadBackgrounds).toHaveBeenCalledTimes(1)
    loadBackgrounds.mockReturnValue(jsonResponse(200, { backgrounds: [
      { id: 'lights', name: '浮光', foreground: 'dark', css: '.background { background: white; }' },
      { id: 'starfield', name: '星空', foreground: 'light', css: '.background { background: black; }' },
    ], issues: [] }))
    await user.click(open)
    const dialog = await screen.findByRole('dialog', { name: '选择卡面样式' })
    const picker = within(dialog)
    await user.click(picker.getByRole('button', { name: '背面' }))
    expect(picker.getByRole('button', { name: '默认', pressed: true })).toBeVisible()
    await user.click(await picker.findByRole('button', { name: '星空' }))
    expect(loadBackgrounds).toHaveBeenCalledTimes(2)
    expect(dialog.querySelector('.task-card--preview .task-card__back')).toHaveAttribute('data-style', 'starfield')
    await user.click(picker.getByRole('button', { name: '正面' }))
    expect(dialog.querySelector('.task-card--preview .task-card__front')).toHaveAttribute('data-style', 'default')
    await user.click(picker.getByRole('button', { name: '背面' }))
    expect(picker.getByRole('button', { name: '星空', pressed: true })).toBeVisible()
    await user.click(picker.getByRole('button', { name: '完成' }))
    expect(screen.queryByRole('dialog', { name: '选择卡面样式' })).not.toBeInTheDocument()
    expect(editor.getByText('正面 · future/aurora（背景不可用） 背面 · 星空')).toBeVisible()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
    await user.click(editor.getByTestId('save-task'))
    expect(JSON.parse(calls.find(call => call.method === 'PUT')!.body!).cardStyle).toEqual({
      front: 'future/aurora', back: 'starfield',
    })
    const saved = screen.getByTestId('task-item')
    expect(saved.querySelector('.task-card__back')).toHaveAttribute('data-style', 'starfield')
    expect(saved.querySelector('.task-card__front')).toHaveAttribute('data-style', 'default')
  })

  it('背景库刷新后只展示现有自定义背景，内置景观可预览，取消编辑不修改原卡面', async () => {
    const user = userEvent.setup()
    const task = { ...TASK, cardStyle: { front: 'lights' } }
    const { calls, loadBackgrounds } = mockTaskFetch(() => jsonResponse(200, { tasks: [task], options: OPTIONS }))
    loadBackgrounds.mockReturnValue(jsonResponse(200, { backgrounds: [
      { id: 'lights', name: '浮光', foreground: 'dark', css: '.background { background: white; }' },
    ], issues: [] }))
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    const card = await screen.findByTestId('task-item')
    expect(card.querySelector('.task-card__front')).toHaveAttribute('data-style', 'lights')
    await user.hover(card)
    await user.click(within(card).getByRole('button', { name: '编辑' }))
    const editor = within(await screen.findByRole('dialog', { name: '编辑 Task' }))
    const open = editor.getByRole('button', { name: '选择卡面样式' })
    await user.click(open)
    const dialog = await screen.findByRole('dialog', { name: '选择卡面样式' })
    const picker = within(dialog)
    expect(picker.getByRole('button', { name: '浮光', pressed: true })).toBeVisible()
    expect(picker.queryByRole('button', { name: '星空' })).not.toBeInTheDocument()
    loadBackgrounds.mockReturnValue(jsonResponse(200, { backgrounds: [], issues: [] }))
    await user.click(picker.getByRole('button', { name: '刷新背景库' }))
    expect(picker.queryByRole('button', { name: '浮光' })).not.toBeInTheDocument()
    expect(picker.getByText('正面 · lights（背景不可用）')).toBeVisible()
    for (const name of ['要塞', '森林', '港湾', '山谷', '平原', '都城', '雪境', '荒漠']) {
      expect(picker.getByRole('button', { name })).toBeEnabled()
    }
    await user.click(picker.getByRole('button', { name: '森林' }))
    expect(dialog.querySelector('.task-card--preview .task-card__front')).toHaveAttribute('data-style', 'forest')
    await user.click(picker.getByRole('button', { name: '完成' }))
    expect(editor.getByText('正面 · 森林 背面 · 默认')).toBeVisible()
    await user.click(editor.getByTestId('task-cancel'))
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
    expect(screen.getByTestId('task-item').querySelector('.task-card__front')).toHaveAttribute('data-style', 'default')
    expect(screen.getByRole('button', { name: '发起 Agent：审查' })).toBeEnabled()
  })

  it('默认 Dock 按登记顺序跳过空组，概览未返回也能取消、键盘改选并保存 ID', async () => {
    const user = userEvent.setup()
    const original = { ...TASK, defaultDock: 'test/alpha' }
    const [alpha, beta, gamma] = REGISTERED_DOCKS
    const registry = dockRegistry([{ ...alpha, groupId: 'z' }, gamma, { ...beta, groupId: 'a' }], {
      groups: [
        { id: 'a', name: 'Alpha', style: 'diamond' },
        { id: 'empty', name: 'Empty', style: 'corners' },
        { id: 'z', name: 'Zulu', style: 'ring' },
      ],
      groupOrder: ['z', 'empty', null, 'a'],
    })
    let finish!: (response: Response) => void
    const overview = new Promise<Response>(resolve => { finish = resolve })
    const { calls } = mockTaskFetch((url, method, body) => {
      if (url === '/api/tasks') return jsonResponse(200, { tasks: [original], options: OPTIONS })
      if (url === '/api/docks/overview?offset=0') return overview
      if (url === '/api/tasks/tpl-review' && method === 'PUT') {
        return jsonResponse(200, { tasks: [{ id: TASK.id, ...JSON.parse(body!) }], options: OPTIONS })
      }
      throw new Error('Unexpected request: ' + url)
    }, () => jsonResponse(200, registry))
    render(<TasksPanel active editRequest={null} onEditRequestHandled={() => {}} />)
    await user.click(await screen.findByTestId('task-edit'))
    const editor = within(await screen.findByRole('dialog', { name: '编辑 Task' }))
    const picker = editor.getByRole('combobox', { name: '默认 Dock' })
    await user.type(editor.getByTestId('task-name'), '（修订）')
    picker.focus()
    await user.keyboard('{Enter}{ArrowDown}')
    const list = within(screen.getByRole('listbox'))
    expect(list.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['组：Zulu', '未分组', '组：Alpha'])
    expect(list.getByRole('option', { selected: true })).toHaveAttribute('data-value', 'test/alpha')
    const next = list.getByRole('option', { name: 'test/gamma · C:\\work\\gamma' })
    expect(picker).toHaveAttribute('aria-activedescendant', next.id)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(picker).toHaveFocus()
    expect(picker).toHaveValue('test/alpha')
    expect(calls.some(call => call.url === '/api/docks/overview?offset=0')).toBe(true)
    await user.keyboard('{Enter}{ArrowDown}{Enter}')
    expect(picker).toHaveFocus()
    expect(picker).toHaveValue('test/gamma')
    expect(calls.some(call => call.method === 'PUT')).toBe(false)
    await act(async () => finish(jsonResponse(503, { message: '概览暂不可用' })))
    await user.click(editor.getByTestId('save-task'))
    expect(await screen.findByTestId('task-feedback')).toHaveAttribute('data-kind', 'success')
    expect(JSON.parse(calls.find(call => call.method === 'PUT')?.body ?? 'null')).toMatchObject({
      name: '审查（修订）', defaultDock: 'test/gamma',
    })
  })

  it('编辑其他字段时保留未登记的默认 Dock', async () => {
    const user = userEvent.setup()
    const original = { ...TASK, defaultDock: 'test/retired' }
    const { calls } = mockTaskFetch((url, method, body) => {
      if (url === '/api/tasks' && method === 'GET') return jsonResponse(200, { tasks: [original], options: OPTIONS })
      if (url === `/api/tasks/${TASK.id}` && method === 'PUT') {
        return jsonResponse(200, { tasks: [{ id: TASK.id, ...JSON.parse(body!) }], options: OPTIONS })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    }, () => jsonResponse(200, dockRegistry(REGISTERED_DOCKS)))

    render(<App />)
    await clickMainTab(user, 'task')
    await user.click(await screen.findByTestId('task-edit'))
    const dialog = screen.getByTestId('task-dialog')
    const picker = within(dialog).getByRole('combobox', { name: '默认 Dock' })
    await vi.waitFor(() => expect(picker).toHaveTextContent('test/retired（未登记）'))
    await user.click(picker)
    const list = within(await screen.findByRole('listbox'))
    expect(list.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['全部 Dock'])
    expect(list.getByRole('option', { name: 'test/alpha · C:\\work\\alpha' })).toBeVisible()
    expect(list.queryByRole('option', { name: /test\/retired/ })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(picker).toHaveValue('test/retired')
    await user.type(within(dialog).getByTestId('task-name'), '（修订）')
    await user.click(within(dialog).getByTestId('save-task'))

    expect(await screen.findByTestId('task-feedback')).toHaveAttribute('data-kind', 'success')
    expect(JSON.parse(calls.find(call => call.method === 'PUT')?.body ?? 'null')).toMatchObject({
      name: '审查（修订）', defaultDock: 'test/retired',
    })
  })
  it('默认显示 Task 卡片，切换列表可查看共享字段，离开再返回仍显示列表', async () => {
    const user = userEvent.setup()
    const literal = { id: 'tpl-literal-1',
    name: '发布检查',
    harness: 'pi',
    taskType: 'normal',
    model: 'deepseek-flash',
    thinking: 'max',
    skill: 'code-review', prompt: '第一行：检查登录\n第二行：保留 "引号" 与反斜杠 \\' }
    mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [literal], options: OPTIONS })
      }
      if (url === '/api/docks/overview?offset=0' && method === 'GET') {
        return jsonResponse(200, {
          docks: REGISTERED_DOCKS.map(({ path }) => ({ path, repository: false, conflict: false })),
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    }, () => jsonResponse(200, dockRegistry(REGISTERED_DOCKS)))

    render(<App />)

    await clickMainTab(user, 'task')
    const card = await screen.findByTestId('task-item')
    expect(within(card).getByRole('heading', { name: literal.name })).toBeVisible()
    expect(card).toHaveAttribute('title', literal.name)
    expect(within(card).getByRole('button', { name: '发起 Agent：发布检查' })).toBeEnabled()
    expect(card).not.toHaveTextContent('第一行：检查登录')
    expect(within(card).queryByText('查看配置与提示词')).not.toBeInTheDocument()
    expect(within(card).queryByTestId('task-linked-behavior')).not.toBeInTheDocument()
    const flip = within(card).getByRole('button', { name: '翻转卡片：发布检查', pressed: false })
    await user.click(flip)
    expect(flip).toHaveAttribute('aria-pressed', 'true')
    const back = card.querySelector('.task-card__back')
    expect(back).toHaveAttribute('data-style', 'default')
    expect(back).toHaveTextContent('deepseek-flash')
    expect(back).toHaveTextContent('思考：max')
    expect(screen.queryByTestId('agent-launch-dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '切换到列表视图' }))
    const list = await screen.findByTestId('task-list')
    const row = within(list).getByTestId('task-item')
    expect(row).toHaveTextContent('发布检查')
    expect(row).toHaveTextContent('pi')
    expect(row).toHaveTextContent('deepseek-flash')
    expect(row).toHaveTextContent('max')
    expect(row).toHaveTextContent('/code-review')
    // prompt 按字面呈现（多行内容不丢失）。
    expect(row.textContent).toContain('第一行：检查登录')
    expect(row.textContent).toContain('第二行：保留 "引号" 与反斜杠 \\')

    // 既有 tab 仍可操作。
    await clickMainTab(user, 'service')
    expect(screen.getByTestId('panel-service')).toBeVisible()
    expect(screen.getByRole('button', { name: '新增服务' })).toBeEnabled()
    await clickMainTab(user, 'dock')
    expect(screen.getByTestId('panel-files')).toBeVisible()
    expect(await screen.findByTestId('dock-list')).toBeVisible()
    await clickMainTab(user, 'task')
    expect(await screen.findByRole('button', { name: '切换到卡片视图' })).toBeEnabled()
    expect(await screen.findByText('查看配置与提示词')).toBeVisible()
  })

  it('按 harness/model 能力限制 thinking，并在切换时保留或重置', async () => {
    const user = userEvent.setup()
    mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [], options: OPTIONS })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'task')
    await screen.findByTestId('task-empty')
    await user.click(screen.getByTestId('task-create-open'))
    const dialog = screen.getByTestId('task-dialog')
    const editor = within(dialog)
    const harness = editor.getByRole('combobox', { name: 'Harness' }) as HTMLSelectElement
    const model = editor.getByRole('combobox', { name: '模型' }) as HTMLSelectElement
    const thinking = editor.getByRole('combobox', { name: '思考级别' }) as HTMLSelectElement
    const skill = editor.getByRole('combobox', { name: '初始 Skill' }) as HTMLSelectElement
    const optionValues = (select: HTMLSelectElement) =>
      Array.from(select.options).map((option) => option.value)

    // 固定选项：harness、model、Skill 都只有已确认值，Skill 仍保留“无”。
    expect(optionValues(harness)).toEqual(['omp', 'pi'])
    expect(optionValues(model)).toEqual(['default', 'gpt-6.1-sol', 'deepseek-flash'])
    expect(optionValues(skill)).toEqual(['', 'teach', 'code-review'])
    expect(Array.from(skill.options).map((option) => option.textContent)).toEqual([
      '无',
      '/teach',
      '/code-review',
    ])

    // model 默认时 thinking 只能沿用默认值；选中项文本必须与控件当前值一致。
    expect(optionValues(thinking)).toEqual(['default'])
    expect(harness.selectedOptions[0].textContent).toBe('omp')
    expect(model.selectedOptions[0].textContent).toBe('沿用 Harness 默认值')
    expect(thinking.selectedOptions[0].textContent).toBe('沿用 Harness 默认值')
    expect(skill.selectedOptions[0].textContent).toBe('无')

    await user.selectOptions(model, 'gpt-6.1-sol')
    expect(optionValues(thinking)).toEqual([
      'default',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    await user.selectOptions(thinking, 'high')

    // 更换 model：仍适用的 thinking 保留。
    await user.selectOptions(model, 'deepseek-flash')
    expect(optionValues(thinking)).toEqual(['default', 'low', 'high', 'max'])
    expect(thinking.value).toBe('high')
    expect(screen.queryByTestId('thinking-notice')).toBeNull()

    await user.selectOptions(thinking, 'max')
    await user.selectOptions(model, 'gpt-6.1-sol')
    expect(thinking.value).toBe('max')

    // 更换为不适用的 model：重置为默认并提示。
    await user.selectOptions(thinking, 'xhigh')
    await user.selectOptions(model, 'deepseek-flash')
    expect(thinking.value).toBe('default')
    expect(screen.getByTestId('thinking-notice')).toHaveTextContent(
      '当前思考级别「xhigh」不适用于 omp / deepseek-flash，已重置为「沿用 Harness 默认值」。',
    )

    // 更换 harness：model 与 thinking 都重置，提示清除。
    await user.selectOptions(model, 'gpt-6.1-sol')
    await user.selectOptions(thinking, 'medium')
    await user.selectOptions(skill, 'teach')
    await user.selectOptions(harness, 'pi')
    expect(model.value).toBe('default')
    expect(thinking.value).toBe('default')
    expect(skill).toHaveValue('teach')
    expect(optionValues(thinking)).toEqual(['default'])
    expect(screen.queryByTestId('thinking-notice')).toBeNull()

    // Pi 的能力表与 OMP 不同：gpt-6.1-sol 不支持 off 但支持 xhigh / max。
    await user.selectOptions(model, 'gpt-6.1-sol')
    expect(optionValues(thinking)).toEqual([
      'default',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    await user.selectOptions(model, 'deepseek-flash')
    expect(optionValues(thinking)).toEqual(['default', 'off', 'low', 'high', 'max'])

    // 从显式模型改回默认模型：thinking 必须重置并提示。
    await user.selectOptions(thinking, 'max')
    await user.selectOptions(model, 'default')
    expect(thinking.value).toBe('default')
    expect(optionValues(thinking)).toEqual(['default'])
    expect(screen.getByTestId('thinking-notice')).toHaveTextContent(
      '当前思考级别「max」不适用于 pi / default，已重置为「沿用 Harness 默认值」。',
    )
  })

  it.each(['omp', 'pi'] as const)('%s 的 chief 与 manager 类型已退役且不可选', async (harness) => {
    const user = userEvent.setup()
    const suite = harness === 'omp'
      ? { suiteType: 'feature', id: 'role-omp', name: '角色工具', harness: 'omp', skills: [], extensions: [] }
      : { suiteType: 'feature', id: 'role-pi', name: '角色工具', harness: 'pi', skills: [], extensions: [], prompts: [], codemode: 'on' }
    const original = { id: 'role-task', name: '角色编辑', harness,
      taskType: 'normal', model: 'deepseek-flash', thinking: 'high', skill: null, prompt: '', suite: suite.id }
    const options = { ...OPTIONS, suites: [suite] }
    const { calls } = mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') return jsonResponse(200, { tasks: [original], options })
      if (url === '/api/tasks/role-task' && method === 'PUT') return jsonResponse(200, { tasks: [original], options })
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })
    render(<App />)
    await clickMainTab(user, 'task')
    await user.click(await screen.findByTestId('task-edit'))
    const dialog = screen.getByTestId('task-dialog')
    const type = within(dialog).getByTestId('task-type')
    expect(within(type).getByRole('option', { name: '流程管理者（manager）' })).toBeDisabled()
    expect(within(type).getByRole('option', { name: '需求分流者（chief）' })).toBeDisabled()
    expect(within(type).getByRole('option', { name: '普通（normal）' })).toBeEnabled()
    const suiteField = within(dialog).getByTestId('task-suite')
    expect(suiteField).toBeVisible()
    expect(suiteField).toHaveValue(suite.id)
    expect(within(suiteField).queryByRole('option', { name: /OMP Common/ })).toBeNull()
    await user.click(within(dialog).getByTestId('save-task'))
    expect(JSON.parse(calls.find(call => call.method === 'PUT')!.body!)).toMatchObject({ taskType: 'normal', harness })
  })

  it('console:launch disables Suite, extensions and Skill without silently dropping prior selections', async () => {
    // S1 / P8: changing the harness while editing a valid Pi Task must not erase its choices to make the save pass.
    const user = userEvent.setup()
    const suite = { suiteType: 'feature', id: 'pi-tools', name: '场景工具', harness: 'pi', skills: [], extensions: [], prompts: [], codemode: 'on' }
    const options = { ...OPTIONS, harnesses: ['omp', 'pi', 'pi-durable'], suites: [suite],
      thinking: { ...OPTIONS.thinking, 'pi-durable': { 'gpt-6.1-sol': ['high'] } } }
    const { calls } = mockTaskFetch(() => jsonResponse(200, {
      tasks: [{ ...TASK, harness: 'pi', skill: 'teach', suite: suite.id }], options,
    }))
    render(<App />)
    await clickMainTab(user, 'task')
    await user.click(await screen.findByTestId('task-edit'))
    const dialog = screen.getByTestId('task-dialog')
    await user.selectOptions(within(dialog).getByTestId('task-harness'), 'pi-durable')
    expect(within(dialog).getByTestId('task-skill')).toBeDisabled()
    expect(within(dialog).getByTestId('task-skill')).toHaveValue('teach')
    expect(within(dialog).getByTestId('task-suite')).toBeDisabled()
    expect(within(dialog).getByTestId('task-suite')).toHaveValue('pi-tools')
    expect(within(dialog).getByText('pi-durable 不支持 Suite。')).toBeVisible()
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(dialog).getByTestId('save-task')).toBeDisabled()
    expect(calls.some(call => call.method === 'PUT')).toBe(false)
  })

  it('新增 Task 时一次保存新分组、选项与多行 prompt 原文', async () => {
    const user = userEvent.setup()
    const prompt = '第一行\n第二行：保留 "引号" 与反斜杠 \\'
    const saved = {
      id: 'tpl-created', name: '审查', group: '开发', harness: 'pi', taskType: 'normal',
      model: 'deepseek-flash', thinking: 'max', skill: 'code-review', prompt,
    }
    const { calls } = mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [], options: OPTIONS })
      }
      if (url === '/api/tasks' && method === 'POST') {
        return jsonResponse(200, { tasks: [saved], options: OPTIONS })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'task')
    await screen.findByTestId('task-empty')
    await user.click(screen.getByTestId('task-create-open'))

    const dialog = screen.getByTestId('task-dialog')
    const editor = within(dialog)
    await user.type(editor.getByTestId('task-name'), '审查')
    await user.click(editor.getByRole('button', { name: '新建分组' }))
    await user.type(editor.getByRole('textbox', { name: '新组名' }), '开发')
    await user.selectOptions(editor.getByTestId('task-harness'), 'pi')
    await user.selectOptions(editor.getByTestId('task-model'), 'deepseek-flash')
    await user.selectOptions(editor.getByTestId('task-thinking'), 'max')
    await user.selectOptions(editor.getByTestId('task-skill'), 'code-review')
    await user.type(editor.getByTestId('task-prompt'), prompt)
    expect(editor.getByTestId('task-suite')).toBeVisible()
    expect(editor.getByTestId('save-task')).toBeVisible()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
    await user.click(editor.getByTestId('save-task'))

    await screen.findByTestId('task-list')
    expect(screen.queryByTestId('task-dialog')).toBeNull()
    expect(calls.filter(call => call.method !== 'GET').map(call => ({ ...call, body: JSON.parse(call.body!) }))).toEqual([{
      url: '/api/tasks', method: 'POST', body: {
        name: '审查', group: '开发', harness: 'pi', taskType: 'normal', model: 'deepseek-flash',
        thinking: 'max', skill: 'code-review', prompt, suite: null, defaultDock: null,
      },
    }])
    expect(screen.getByRole('button', { name: 'group：审查（开发）' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '切换到列表视图' }))
    const row = screen.getByTestId('task-item')
    expect(row).toHaveTextContent('审查')
    expect(row).toHaveTextContent('deepseek-flash')
    expect(row).toHaveTextContent('/code-review')
    expect(screen.getByTestId('task-feedback')).toHaveTextContent('已创建 Task：审查')
  })

  it('编辑 Task 只有后端确认后才更新列表，改名不改变默认景观', async () => {
    const user = userEvent.setup()
    const first = { id: 'tpl-a',
    name: '旧名字',
    harness: 'omp',
    taskType: 'normal',
    model: 'default',
    thinking: 'default',
    skill: null, prompt: '旧 prompt' }
    const second = { id: 'tpl-b',
    name: '待删除',
    harness: 'pi',
    taskType: 'normal',
    model: 'gpt-6.1-sol',
    thinking: 'off',
    skill: 'teach', prompt: '' }
    const edited = { ...first,
    name: '新名字',
    harness: 'pi',
    taskType: 'normal',
    model: 'gpt-6.1-sol',
    thinking: 'medium',
    skill: 'code-review', prompt: '第一行\n第二行' }
    const saving = Promise.withResolvers<Response>()
    const { calls } = mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [first, second], options: OPTIONS })
      }
      if (url === '/api/tasks/tpl-a' && method === 'PUT') return saving.promise
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'task')
    const card = (await screen.findByRole('heading', { name: first.name })).closest('li')!
    const landscape = card.querySelector('.task-card__front [data-landscape]')!.getAttribute('data-landscape')
    await user.click(screen.getByRole('button', { name: '切换到列表视图' }))
    const list = await screen.findByTestId('task-list')
    const rows = within(list).getAllByTestId('task-item')
    expect(rows.map((row) => row.getAttribute('data-task-id'))).toEqual(['tpl-a', 'tpl-b'])

    // 编辑：表单带回全部已保存值。
    await user.click(within(rows[0]).getByTestId('task-edit'))
    const dialog = screen.getByTestId('task-dialog')
    expect((within(dialog).getByTestId('task-name') as HTMLInputElement).value).toBe('旧名字')
    expect((within(dialog).getByTestId('task-prompt') as HTMLTextAreaElement).value).toBe(
      '旧 prompt',
    )
    await user.clear(within(dialog).getByTestId('task-name'))
    await user.type(within(dialog).getByTestId('task-name'), '新名字')
    await user.selectOptions(within(dialog).getByTestId('task-harness'), 'pi')
    await user.selectOptions(within(dialog).getByTestId('task-model'), 'gpt-6.1-sol')
    await user.selectOptions(within(dialog).getByTestId('task-thinking'), 'medium')
    await user.selectOptions(within(dialog).getByTestId('task-skill'), 'code-review')
    await user.clear(within(dialog).getByTestId('task-prompt'))
    await user.type(within(dialog).getByTestId('task-prompt'), '第一行\n第二行')
    await user.click(within(dialog).getByTestId('save-task'))

    expect(within(dialog).getByTestId('save-task')).toBeDisabled()
    expect(within(list).getByRole('heading', { name: first.name })).toBeVisible()
    expect(within(list).queryByRole('heading', { name: edited.name })).not.toBeInTheDocument()
    await act(async () => saving.resolve(jsonResponse(200, { tasks: [edited, second], options: OPTIONS })))
    const put = calls.find((call) => call.method === 'PUT')
    expect(put?.url).toBe('/api/tasks/tpl-a')
    expect(JSON.parse(put?.body ?? 'null')).toEqual({ name: '新名字',
    harness: 'pi',
    taskType: 'normal',
    model: 'gpt-6.1-sol',
    thinking: 'medium',
    skill: 'code-review', prompt: '第一行\n第二行', suite: null, defaultDock: null })
    expect(screen.getAllByTestId('task-item')[0]).toHaveTextContent('新名字')
    expect(screen.getByTestId('task-feedback')).toHaveTextContent('已保存 Task：新名字')
    await user.click(screen.getByRole('button', { name: '切换到卡片视图' }))
    const renamed = screen.getByRole('heading', { name: edited.name }).closest('li')!
    expect(renamed.querySelector('.task-card__front [data-landscape]')).toHaveAttribute('data-landscape', landscape)
  })

  it('保存失败不表示已保存，列表保持此前读取到的值', async () => {
    const user = userEvent.setup()
    const existing = { id: 'tpl-existing',
    name: '已保存',
    harness: 'omp',
    taskType: 'normal',
    model: 'default',
    thinking: 'default',
    skill: null, prompt: '' }
    mockTaskFetch((url, method) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [existing], options: OPTIONS })
      }
      if (url === '/api/tasks' && method === 'POST') {
        return jsonResponse(500, {
          code: 'tasks-write-failed',
          message: '保存 Task 失败：磁盘不可写；此前已保存的 Task 保持不变。',
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'task')
    await screen.findByTestId('task-list')
    await user.click(screen.getByTestId('task-create-open'))
    const dialog = screen.getByTestId('task-dialog')
    await user.type(within(dialog).getByTestId('task-name'), '不应保存')
    await user.click(within(dialog).getByTestId('save-task'))

    expect(await within(dialog).findByTestId('task-form-error')).toHaveTextContent(
      '保存 Task 失败：磁盘不可写；此前已保存的 Task 保持不变。',
    )
    expect(screen.getByTestId('task-dialog')).toBeVisible()
    expect(screen.queryByTestId('task-feedback')).toBeNull()
    const list = screen.getByTestId('task-list')
    expect(list).toHaveTextContent('已保存')
    expect(list).not.toHaveTextContent('不应保存')
  })

  it('空值与多行 prompt 都能保存，Skill 可保持不选', async () => {
    const user = userEvent.setup()
    const { calls } = mockTaskFetch((url, method, body) => {
      if (url === '/api/tasks' && method === 'GET') {
        return jsonResponse(200, { tasks: [], options: OPTIONS })
      }
      if (url === '/api/tasks' && method === 'POST') {
        const payload = JSON.parse(body ?? '{}')
        return jsonResponse(200, {
          tasks: [{ id: 'tpl-empty', ...payload }],
          options: OPTIONS,
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'task')
    await screen.findByTestId('task-empty')
    await user.click(screen.getByTestId('task-create-open'))
    const dialog = screen.getByTestId('task-dialog')
    await user.type(within(dialog).getByTestId('task-name'), '空 prompt Bot')
    expect((within(dialog).getByTestId('task-prompt') as HTMLTextAreaElement).value).toBe('')
    expect((within(dialog).getByTestId('task-skill') as HTMLSelectElement).value).toBe('')
    await user.click(within(dialog).getByTestId('save-task'))

    await screen.findByTestId('task-list')
    const post = calls.find((call) => call.method === 'POST')
    expect(JSON.parse(post?.body ?? 'null')).toMatchObject({
      name: '空 prompt Bot',
      skill: null,
      prompt: '',
      model: 'default',
      thinking: 'default',
    })
    expect(screen.getByTestId('task-item')).toHaveTextContent('空 prompt Bot')
  })
})
