import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from '../../src/app/App'
import { clickMainTab } from '../support/navigation'
import { dockRegistry } from '../support/dockRegistry'
import { fetchDocks, type DockRegistration } from '../../src/controllers/dockController'
import { emptyTaskCatalog } from '../support/taskCatalog'

/** 一个只提供客户端真正用到的成员的 JSON 答复。 */
function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

/** 一个可以稍后再答复的请求：用来观察「答复到达之前」的界面。 */
function deferredReply() {
  let settle: (response: Response) => void = () => {}
  const promise = new Promise<Response>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

type RecordedCall = { url: string; method: string; body: string | null }

/** 记录 Dock 请求并按用例给定的答复返回；未覆盖的地址一律视为错误。 */
function mockDockFetch(
  reply: (url: string, method: string, body: string | null) => Promise<Response> | Response,
  summary: (dock: DockRegistration) => unknown = ({ path }) => ({ path, repository: false, conflict: false }),
) {
  const calls: RecordedCall[] = []
  let docks: DockRegistration[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const catalog = emptyTaskCatalog(input, init)
    if (catalog) return catalog
    const body = typeof init?.body === 'string' ? init.body : null
    calls.push({ url, method, body })
    if (url === '/api/docks/overview?offset=0' && method === 'GET') {
      return jsonResponse(200, { docks: docks.map(summary) })
    }
    const response = await reply(url, method, body)
    if (!response.ok) return response
    const list = await response.json()
    docks = list.docks
    return Response.json(list, { status: response.status })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Dock 登记快照', () => {
  const group = { id: 'g1', name: '项目', style: 'ring' } as const
  const empty = { id: 'g2', name: '空组', style: 'corners' } as const
  const free = { id: 'free', path: 'C:/free', groupId: null }
  const member = { id: 'work', path: 'C:/work', groupId: 'g1' }
  const snapshot = dockRegistry([free, member], {
    groups: [group, empty], groupOrder: [null, 'g2', 'g1'],
  })

  it('未分组在前时仍按 ID 识别成员并保留空组位置', async () => {
    mockDockFetch(() => jsonResponse(200, snapshot))
    expect(await fetchDocks()).toMatchObject({
      kind: 'ok', groups: expect.arrayContaining([group, empty]), groupOrder: [null, 'g2', 'g1'],
      docks: [free, { ...member, group }],
    })
  })

  it.each<[string, object]>([
    ['缺少创建状态', { creation: undefined }],
    ['缺少组清单', { groups: undefined }],
    ['纹样未知', { groups: [group, { ...empty, style: 'unknown' }] }],
    ['遗漏空组', { groupOrder: [null, 'g1'] }],
    ['重复空组', { groupOrder: [null, 'g2', 'g2', 'g1'] }],
    ['遗漏未分组位置', { groupOrder: ['g2', 'g1'] }],
    ['重复未分组位置', { groupOrder: [null, 'g2', null, 'g1'] }],
    ['归属缺失', { docks: [{ id: free.id, path: free.path }, member] }],
    ['旧组名字段', { docks: [free, { ...member, group: '项目' }] }],
    ['归属未知', { docks: [free, { ...member, groupId: 'missing' }] }],
    ['重复登记 ID', { docks: [free, { ...member, id: free.id }] }],
    ['成员与组序不符', { docks: [member, free] }],
  ])('%s 时不接受成功响应', async (_, invalid) => {
    mockDockFetch(() => jsonResponse(200, { ...snapshot, ...invalid }))
    expect(await fetchDocks()).toEqual({ kind: 'unreachable' })
  })
})

it('新建分组回执不可用时保留自动纹样，核对同名组后不重复创建', async () => {
  const user = userEvent.setup()
  const created = { id: 'current', name: '文献', style: 'diamond' } as const
  let saved = false
  const { calls } = mockDockFetch((url, method) => {
    if (url === '/api/docks' && method === 'GET') return jsonResponse(200, dockRegistry([], { groups: saved ? [created] : [] }))
    if (url === '/api/docks/groups' && method === 'POST') {
      saved = true
      return jsonResponse(200, { groups: [created] })
    }
    throw Error(url)
  })
  render(<App />)
  await clickMainTab(user, 'dock')
  await screen.findByTestId('dock-empty')
  await user.click(screen.getByRole('button', { name: '新建分组' }))
  const dialog = within(screen.getByRole('dialog', { name: '新建分组' }))
  const draft = dialog.getByLabelText('分组名称')
  await user.type(draft, '文献{Enter}')
  expect(await dialog.findByText(/已有同名分组：「文献」，纹样 1/)).toBeVisible()
  expect(dialog.getByRole('alert')).toHaveTextContent('无法确认')
  expect(dialog.getByLabelText('纹样 1')).toBeChecked()
  expect(dialog.getByRole('button', { name: '保存分组' })).toBeDisabled()
  await user.type(draft, '{Enter}二')
  expect(dialog.getByRole('button', { name: '保存分组' })).toBeEnabled()
  expect(dialog.getByLabelText('纹样 2')).toBeChecked()
  await user.click(dialog.getByRole('button', { name: '取消' }))
  expect(screen.getByRole('button', { name: '文献 更多操作' })).toBeVisible()
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

it('编辑回执丢失后只按原 ID 对照名称和纹样，只有不同的草稿才能再次提交', async () => {
  const user = userEvent.setup()
  const original = { id: 'original', name: '书目', style: 'diamond' } as const
  const updated = { ...original, name: '文献', style: 'ring' } as const
  const latest = deferredReply()
  let reads = 0
  const { calls } = mockDockFetch((url, method) => {
    if (url === '/api/docks' && method === 'GET') return ++reads === 1
      ? jsonResponse(200, dockRegistry([], { groups: [original] })) : latest.promise
    if (url === '/api/docks/groups' && method === 'PUT') return Promise.reject(Error('connection reset'))
    throw Error(url)
  })
  render(<App />)
  await clickMainTab(user, 'dock')
  await user.click(await screen.findByRole('button', { name: '书目 更多操作' }))
  await user.click(screen.getByRole('button', { name: '编辑分组' }))
  const dialog = within(screen.getByRole('dialog', { name: '编辑分组' }))
  const input = dialog.getByLabelText('分组名称')
  const save = dialog.getByRole('button', { name: '保存分组' })
  await user.clear(input)
  await user.type(input, updated.name)
  await user.click(dialog.getByLabelText('纹样 3'))
  await user.click(save)
  expect(await dialog.findByRole('alert')).toHaveTextContent('正在刷新分组')
  expect(save).toBeDisabled()
  await user.type(input, '二{Enter}')
  latest.settle(jsonResponse(200, dockRegistry([], { groups: [{ ...original, id: 'another' }, updated] })))
  expect(await dialog.findByText(/当前分组：「文献」，纹样 3/)).toBeVisible()
  expect(input).toHaveFocus()
  expect(save).toBeEnabled()
  await user.keyboard('{Backspace}')
  expect(save).toBeDisabled()
  await user.click(dialog.getByLabelText('纹样 4'))
  expect(save).toBeEnabled()
  expect(calls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body!))).toEqual([updated])
})

it('改组遇到失效目标和读取失败时保留纹样，重试读取不重复移动且不抢输入焦点', async () => {
  const user = userEvent.setup()
  const dock = { id: 'alpha', path: 'C:/alpha' }
  const registry = (id: string) => dockRegistry([dock], { groups: [{ id, name: '调研', style: 'ring' }] })
  const retry = deferredReply()
  let reads = 0
  const { calls } = mockDockFetch((url, method) => {
    if (url === '/api/docks' && method === 'GET') {
      reads++
      if (reads === 1) return jsonResponse(200, registry('old'))
      if (reads === 2) return jsonResponse(503, { code: 'read-failed', message: '登记库暂时不可用' })
      return retry.promise
    }
    if (url === '/api/docks/group' && method === 'PUT') {
      return jsonResponse(404, { code: 'group-not-found', message: '分组已不存在' })
    }
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  })
  render(<App />)
  await clickMainTab(user, 'dock')
  await user.click(await screen.findByRole('button', { name: 'group：alpha（未分组）' }))
  const dialog = within(screen.getByRole('dialog', { name: '调整分组' }))
  const choices = dialog.getByLabelText('选择分组')
  const draft = dialog.getByLabelText('新组名')
  await user.type(draft, '新组')
  await user.click(dialog.getByLabelText('纹样 4'))
  await user.selectOptions(choices, 'old')
  const reload = await dialog.findByRole('button', { name: '重新读取分组' })
  expect(dialog.getByRole('alert')).toHaveTextContent('登记库暂时不可用')
  expect(choices).toBeDisabled()
  await user.click(reload)
  await user.type(draft, '草稿{Enter}')
  expect(dialog.getByRole('button', { name: '创建并移入' })).toBeDisabled()
  expect(dialog.getByRole('alert')).toHaveTextContent('正在刷新分组')
  retry.settle(jsonResponse(200, registry('replacement')))
  expect(await dialog.findByText('组：调研', { selector: 'option[value="replacement"]' })).toBeInTheDocument()
  expect(choices).toBeEnabled()
  expect(choices).toHaveValue('')
  expect(draft).toHaveFocus()
  expect(draft).toHaveValue('新组草稿')
  expect(dialog.getByLabelText('纹样 4')).toBeChecked()
  expect(calls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body!))).toEqual([
    { id: 'alpha', groupId: 'old' },
  ])
})

it('分组保存失败保留原组和编辑框，移走最后一个成员后保留空组', async () => {
  const user = userEvent.setup()
  const dock = { id: 'alpha', path: 'C:/alpha' }
  const groups = [{ id: 'g1', name: '原组', style: 'checker' } as const]
  let groupId: string | null = 'g1'
  const registry = () => dockRegistry([{ ...dock, groupId }], { groups })
  const { calls } = mockDockFetch((url, method, body) => {
    if (url === '/api/docks' && method === 'GET') return jsonResponse(200, registry())
    if (url === '/api/docks/group' && method === 'PUT') {
      if (JSON.parse(body!).groupId === null) {
        groupId = null
        return jsonResponse(200, registry())
      }
      return jsonResponse(409, { code: 'write-failed', message: '无法保存登记列表' })
    }
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  })
  render(<App />)
  await clickMainTab(user, 'dock')
  await user.click(await screen.findByRole('button', { name: 'group：alpha（原组）' }))
  const dialog = within(screen.getByRole('dialog', { name: '调整分组' }))
  await user.type(dialog.getByLabelText('新组名'), '新组')
  await user.click(dialog.getByLabelText('纹样 4'))
  await user.click(dialog.getByRole('button', { name: '创建并移入' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent('无法保存登记列表')
  expect(dialog.getByLabelText('选择分组')).toHaveDisplayValue('组：原组')
  expect(dialog.getByLabelText('新组名')).toHaveValue('新组')
  expect(dialog.getByLabelText('纹样 4')).toBeChecked()
  await user.selectOptions(dialog.getByLabelText('选择分组'), '')
  expect(await screen.findByRole('button', { name: 'group：alpha（未分组）' })).toBeEnabled()
  const list = within(screen.getByTestId('dock-list'))
  expect(list.getByRole('button', { name: /组：原组\s*0/ })).toBeVisible()
  expect(list.getByRole('button', { name: /未分组\s*1/ })).toBeVisible()
  expect(calls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body!))).toEqual([
    { id: 'alpha', newGroup: { name: '新组', style: 'corners' } },
    { id: 'alpha', groupId: null },
  ])
  expect(screen.getByRole('button', { name: `浏览 ${dock.path}` })).toBeVisible()
})

describe('Dock 列表：关联工作树的来源与合入状态', () => {
  const target = { id: 'team/child', path: 'C:\\work\\child' }
  const sources = [
    { id: 'team/base', branch: 'main' },
    { id: 'other/base', branch: 'release/next' },
    { id: 'team/detached' },
  ]

  it('选择来源保留登记的分组顺序，只列出同仓库的候选项', async () => {
    const user = userEvent.setup()
    const registry = dockRegistry([
      { id: 'team/detached', path: 'D:/detached' },
      target,
      { id: 'other/base', path: 'D:/other', groupId: 'g3' },
      { id: 'elsewhere', path: 'D:/elsewhere', groupId: 'g2' },
      { id: 'team/base', path: 'D:/base', groupId: 'g1' },
    ], {
      groups: [
        { id: 'g1', name: 'A', style: 'diamond' },
        { id: 'g2', name: '隐藏', style: 'ring' },
        { id: 'g3', name: 'Z', style: 'chevron' },
        { id: 'g4', name: '空组', style: 'checker' },
      ],
      groupOrder: [null, 'g3', 'g4', 'g2', 'g1'],
    })
    mockDockFetch(() => jsonResponse(200, registry), ({ path }) => path === target.path ? {
      path, repository: true, linkedWorktree: true, branch: 'feature', conflict: false,
      sourceCandidates: sources, merge: { kind: 'unset' },
    } : { path, repository: false, conflict: false })
    render(<App />)
    await clickMainTab(user, 'dock')
    await user.click(await screen.findByRole('button', { name: '设置来源 Dock' }))
    const dialog = within(screen.getByRole('dialog', { name: '选择来源 Dock' }))
    expect(dialog.getAllByRole('radio').map(input => input.getAttribute('value'))).toEqual(['team/detached', 'other/base', 'team/base'])
    expect(dialog.getByText('组：Z').parentElement).toHaveTextContent('other/base')
    expect(dialog.getByText('组：A').parentElement).toHaveTextContent('team/base')
    expect(dialog.getByText('未分组').parentElement).toHaveTextContent('team/detached')
    expect(dialog.queryByText('组：隐藏')).toBeNull()
    expect(dialog.queryByText('组：空组')).toBeNull()
  })

  it('键盘打开来源选择，按完整 ID 区分同名 Dock，改选与清除后刷新合入状态', async () => {
    const user = userEvent.setup()
    const { calls } = mockDockFetch((url, method, body) => {
      if (url === '/api/docks' && method === 'GET') return jsonResponse(200, dockRegistry([target]))
      if (url === '/api/docks/worktree/source' && method === 'PUT') {
        const { sourceDockId } = JSON.parse(body!)
        return jsonResponse(200, dockRegistry([sourceDockId ? { ...target, sourceDockId } : target]))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    }, ({ path, sourceDockId }) => ({
      path, repository: true, linkedWorktree: true, branch: 'feature/login', conflict: true, pendingCount: 2,
      ...(sourceDockId ? { sourceDockId } : {}), sourceCandidates: sources,
      merge: sourceDockId === 'team/base' ? { kind: 'synced', branch: 'main' }
        : sourceDockId === 'other/base' ? { kind: 'unmerged', branch: 'release/next', count: 7 }
          : { kind: 'unset' },
    }))
    render(<App />)
    await clickMainTab(user, 'dock')
    const setup = await screen.findByRole('button', { name: '设置来源 Dock' })
    const browse = screen.getByRole('button', { name: `浏览 ${target.path}` })
    expect(browse).toHaveTextContent('WT')
    expect(browse).toHaveTextContent('feature/login')
    expect(browse).toHaveTextContent(target.id)
    expect(browse).toHaveTextContent(target.path)
    setup.focus()
    await user.keyboard('{Enter}')
    const chooser = within(screen.getByRole('dialog', { name: '选择来源 Dock' }))
    expect(chooser.getByRole('radio', { name: 'team/detached · 无目标分支' })).toBeVisible()
    await user.click(chooser.getByRole('radio', { name: 'team/base · main' }))
    await user.click(chooser.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('已同步')).toBeVisible()
    expect(screen.getByLabelText('2 项待提交，存在冲突')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '来源：base · main' }))
    expect(screen.getByRole('radio', { name: 'team/base · main' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'other/base · release/next' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('未合入 7')).toBeVisible()
    expect(screen.queryByText('已同步')).toBeNull()
    await user.click(screen.getByRole('button', { name: '来源：base · release/next' }))
    await user.click(screen.getByRole('button', { name: '清除来源' }))
    expect(await screen.findByRole('button', { name: '设置来源 Dock' })).toHaveFocus()
    expect(screen.queryByText('未合入 7')).toBeNull()
    expect(calls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body!))).toEqual([
      { id: target.id, sourceDockId: 'team/base' },
      { id: target.id, sourceDockId: 'other/base' },
      { id: target.id, sourceDockId: null },
    ])
  })

  it('区分已合入、无目标分支与来源不可用，来源失效时仍可清除，失败不关闭选择框', async () => {
    const user = userEvent.setup()
    const docks = [
      { ...target, sourceDockId: 'team/base' },
      { id: 'team/second', path: 'C:\\work\\second', sourceDockId: 'team/detached' },
      { id: 'team/third', path: 'C:\\work\\third', sourceDockId: 'team/missing' },
      { id: 'team/base', path: 'C:\\work\\base' },
    ]
    const sync = {
      upstream: { remote: 'origin', branch: 'main', short: 'origin/main' }, ahead: 4, behind: 0,
      remoteCheckedAt: null, remoteChecking: false, remoteCheckError: null,
    }
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') return jsonResponse(200, dockRegistry(docks))
      return jsonResponse(409, { code: 'registry-write-failed', message: '无法写入登记列表。' })
    }, ({ path, sourceDockId }) => sourceDockId ? {
      path, repository: true, conflict: false, linkedWorktree: true, sourceDockId, sourceCandidates: sources,
      merge: sourceDockId === 'team/base' ? { kind: 'merged', branch: 'main' }
        : sourceDockId === 'team/detached' ? { kind: 'noBranch' } : { kind: 'unavailable' },
    } : { path, repository: true, conflict: false, sync })
    render(<App />)
    await clickMainTab(user, 'dock')
    expect(await screen.findByText('已合入')).toBeVisible()
    expect(screen.getByRole('button', { name: '来源：detached' })).toBeEnabled()
    expect(screen.getByText('无目标分支')).toBeVisible()
    expect(screen.getByTestId('git-ahead')).toHaveTextContent('↑ 4')
    expect(screen.getByRole('button', { name: `浏览 ${docks[3].path}` })).toHaveTextContent('↑ 4')
    await user.click(screen.getByRole('button', { name: '来源不可用' }))
    const chooser = within(screen.getByRole('dialog', { name: '选择来源 Dock' }))
    expect(chooser.getByText('team/missing')).toBeVisible()
    await user.click(chooser.getByRole('button', { name: '清除来源' }))
    expect(await chooser.findByRole('alert')).toHaveTextContent('无法写入登记列表。')
    expect(chooser.getByRole('button', { name: '清除来源' })).toBeEnabled()
  })
})

describe('文件列表：Dock 登记', () => {
  it('进入文件列表才读取后端共享列表，不显示客户端文件选择器', async () => {
    const user = userEvent.setup()
    const { calls } = mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([
          { id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/beta', path: 'D:\\projects\\local-checkout' },
        ]))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    expect(calls).toHaveLength(0)
    expect(document.querySelector('input[type="file"]')).toBeNull()

    await clickMainTab(user, 'dock')

    const list = await screen.findByTestId('dock-list')
    expect(within(list).getAllByTestId('dock-item')).toHaveLength(2)
    expect(within(list).getByText('alpha')).toBeVisible()
    expect(within(list).getByText('beta')).toBeVisible()
    expect(within(list).getByText('test/beta')).toBeVisible()
    expect(within(list).getByText('D:\\projects\\local-checkout')).toBeVisible()
    const row = within(list).getByRole('button', { name: '浏览 C:\\work\\alpha' })
    expect(row).toHaveTextContent('alpha')
    expect(within(list).queryByRole('button', { name: '浏览' })).toBeNull()
    expect(calls[0]).toMatchObject({ url: '/api/docks', method: 'GET' })
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })

  it('同名末级目录仍是两个独立登记，完整路径保留在浏览入口', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([
          { id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'other/alpha', path: 'D:\\projects\\alpha' },
        ]))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    const list = await screen.findByTestId('dock-list')

    expect(within(list).getAllByText('alpha')).toHaveLength(2)
    const first = within(list).getByRole('button', { name: '浏览 C:\\work\\alpha' })
    const second = within(list).getByRole('button', { name: '浏览 D:\\projects\\alpha' })
    expect(first).toBeVisible()
    expect(second).toBeVisible()
    expect(first).toHaveAttribute('title', 'C:\\work\\alpha')
    expect(second).toHaveAttribute('title', 'D:\\projects\\alpha')
    expect(within(list).queryByTestId('dock-detail')).toBeNull()
  })

  it('直接显示 Dock 列表，登记与新增都只在弹窗中输入', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }], {
          creation: { available: true, parentDirectory: 'E:\\Developer\\bot-playground' },
        }))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')

    expect(
      screen.queryByText(/这里的路径指 Pi-Argonauts 服务所在电脑上的目录/),
    ).toBeNull()
    expect(screen.queryByTestId('dock-path')).toBeNull()

    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    const registerDialog = screen.getByTestId('register-dialog')
    expect(registerDialog).toBeVisible()
    expect(within(registerDialog).getByLabelText('服务器目录路径')).toBeVisible()
    await user.click(screen.getByTestId('register-cancel'))
    expect(screen.queryByTestId('register-dialog')).toBeNull()
    expect(screen.queryByTestId('dock-path')).toBeNull()

    await user.click(screen.getByTestId('create-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    const createDialog = screen.getByTestId('create-dialog')
    expect(createDialog).toBeVisible()
    expect(within(createDialog).getByLabelText('新 Dock 名称')).toBeVisible()
    expect(createDialog).toHaveTextContent('E:\\Developer\\bot-playground')
    await user.click(screen.getByTestId('create-cancel'))
    expect(screen.queryByTestId('create-dialog')).toBeNull()
  })

  it('未配置创建父目录时禁用新增并给出明确提示', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([], { creation: { available: false } }))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-empty')

    expect(screen.getByTestId('create-open')).toBeDisabled()
    expect(screen.getByTestId('create-unavailable')).toHaveTextContent(
      'create_parent_directory',
    )
    expect(screen.getByTestId('register-open')).toBeEnabled()
  })

  it('新增 Dock 在弹窗确认后才发送名称并显示创建路径', async () => {
    const user = userEvent.setup()
    const reply = deferredReply()
    const { calls } = mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([], {
          creation: { available: true, parentDirectory: 'E:\\Developer\\bot-playground' },
        }))
      }
      if (url === '/api/docks/create' && method === 'POST') {
        return reply.promise
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-empty')

    await user.click(screen.getByTestId('create-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('新 Dock 名称'), 'new-project')
    await user.click(screen.getByTestId('create-dock'))

    expect(screen.queryByTestId('dock-feedback')).toBeNull()
    expect(screen.getByTestId('create-dock')).toBeDisabled()

    reply.settle(
      jsonResponse(200, dockRegistry([{ id: 'test/new-project', path: 'E:\\Developer\\bot-playground\\new-project' }], {
        creation: { available: true, parentDirectory: 'E:\\Developer\\bot-playground' },
      })),
    )

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'success')
    expect(feedback).toHaveTextContent(
      '已创建：E:\\Developer\\bot-playground\\new-project',
    )
    expect(screen.queryByTestId('create-dialog')).toBeNull()
    expect(await screen.findByText('new-project')).toBeVisible()

    const post = calls.find(
      (call) => call.url === '/api/docks/create' && call.method === 'POST',
    )
    expect(post).toBeDefined()
    expect(JSON.parse(post!.body!)).toEqual({ id: 'test/new-project', name: 'new-project' })
  })

  it('新增失败时保留弹窗并显示后端给出的失败阶段与完整目录', async () => {
    const user = userEvent.setup()
    const keptPath = 'E:\\Developer\\bot-playground\\kept-project'
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }], {
          creation: { available: true, parentDirectory: 'E:\\Developer\\bot-playground' },
        }))
      }
      if (url === '/api/docks/create' && method === 'POST') {
        return jsonResponse(500, {
          code: 'dock-registration-failed',
          message: `目录与 Git 初始化已完成，但 Dock 登记失败，目录已保留：${keptPath}；保存 Dock 登记列表失败：拒绝访问。原登记列表未被修改。`,
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')

    await user.click(screen.getByTestId('create-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('新 Dock 名称'), 'kept-project')
    await user.click(screen.getByTestId('create-dock'))

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'error')
    expect(feedback).toHaveTextContent('目录与 Git 初始化已完成')
    expect(feedback).toHaveTextContent(keptPath)
    expect(screen.getByTestId('create-dialog')).toBeVisible()
    expect(screen.queryByText('已创建')).toBeNull()
    expect(
      screen.getByRole('button', { name: '浏览 C:\\work\\alpha' }),
    ).toBeVisible()
  })

  it('登记成功后显示成功并更新列表；答复到达之前不显示成功', async () => {
    const user = userEvent.setup()
    const reply = deferredReply()
    const { calls } = mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry())
      }
      if (url === '/api/docks' && method === 'POST') {
        return reply.promise
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    expect(await screen.findByTestId('dock-empty')).toBeVisible()

    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('服务器目录路径'), 'E:\\work\\new-project')
    await user.click(screen.getByTestId('register-dock'))

    // 后端还没有确认持久化：页面不能抢先显示成功。
    expect(screen.queryByTestId('dock-feedback')).toBeNull()
    expect(screen.getByTestId('register-dock')).toBeDisabled()

    reply.settle(
      jsonResponse(200, dockRegistry([{ id: 'test/new-project', path: 'E:\\work\\new-project' }])),
    )

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'success')
    expect(feedback).toHaveTextContent('已登记')
    expect(
      await screen.findByRole('button', { name: '浏览 E:\\work\\new-project' }),
    ).toBeVisible()

    const post = calls.find((call) => call.url === '/api/docks' && call.method === 'POST')
    expect(post).toBeDefined()
    expect(JSON.parse(post!.body!)).toEqual({ id: 'test/new-project', path: 'E:\\work\\new-project' })
  })

  it.each([
    { name: '已有空组', target: { groupId: 'g1' }, groupId: 'g1' },
    { name: '新组', target: { newGroup: { name: '新组' } }, groupId: 'g2' },
    { name: '手选重复纹样', target: { newGroup: { name: '手选重复纹样', style: 'ring' } }, groupId: 'g2' },
  ])('登记到$name 时区分已有 ID 与原位建组', async ({ name, target, groupId }) => {
    const user = userEvent.setup()
    const dock = { id: 'project', path: 'C:/project' }
    const existing = { id: 'g1', name: '已有空组', style: 'ring' } as const
    const created = { id: 'g2', name, style: name === '手选重复纹样' ? 'ring' : 'diamond' } as const
    let registry = dockRegistry([], { groups: [existing] })
    const { calls } = mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'POST') {
        registry = dockRegistry([{ ...dock, groupId }], {
          groups: groupId === 'g1' ? [existing] : [existing, created],
        })
        return jsonResponse(200, registry)
      }
      if (url === '/api/docks' && method === 'GET') return jsonResponse(200, registry)
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    expect(await screen.findByRole('button', { name: /组：已有空组\s*0/ })).toBeVisible()
    expect(screen.queryByTestId('dock-empty')).toBeNull()
    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), dock.id)
    await user.type(screen.getByLabelText('服务器目录路径'), dock.path)
    await user.type(screen.getByLabelText('分组（可选）'), name)
    if (name === '手选重复纹样') {
      await user.click(screen.getByLabelText('纹样 3'))
      await user.clear(screen.getByLabelText('分组（可选）'))
      await user.type(screen.getByLabelText('分组（可选）'), '已有空组')
      expect(screen.queryByRole('radio')).toBeNull()
      await user.clear(screen.getByLabelText('分组（可选）'))
      await user.type(screen.getByLabelText('分组（可选）'), name)
      expect(screen.getByLabelText('纹样 3')).toBeChecked()
    }
    await user.click(screen.getByTestId('register-dock'))

    expect(await screen.findByRole('button', { name: `group：project（${name}）` })).toBeEnabled()
    expect(calls.filter(call => call.method === 'POST').map(call => JSON.parse(call.body!))).toEqual([
      { ...dock, ...target },
    ])
  })

  it('非法路径被后端拒绝时显示明确失败，不显示成功也不改动列表', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      }
      if (url === '/api/docks' && method === 'POST') {
        return jsonResponse(400, {
          code: 'path-not-found',
          message: '该路径在服务器上不存在。',
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')

    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('服务器目录路径'), 'C:\\work\\missing')
    await user.click(screen.getByTestId('register-dock'))

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'error')
    expect(feedback).toHaveTextContent('该路径在服务器上不存在。')
    expect(feedback).not.toHaveTextContent('已登记')
    expect(
      screen.getByRole('button', { name: '浏览 C:\\work\\alpha' }),
    ).toBeVisible()
  })

  it('存储写入失败显示失败并保留原列表，不把失败当成成功', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry([{ id: 'test/alpha', path: 'C:\\work\\alpha' }]))
      }
      if (url === '/api/docks' && method === 'POST') {
        return jsonResponse(500, {
          code: 'registry-write-failed',
          message: '保存 Dock 登记列表失败：拒绝访问。原登记列表未被修改。',
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')

    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('服务器目录路径'), 'C:\\work\\second')
    await user.click(screen.getByTestId('register-dock'))

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'error')
    expect(feedback).toHaveTextContent('原登记列表未被修改')
    expect(
      screen.getByRole('button', { name: '浏览 C:\\work\\alpha' }),
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: '浏览 C:\\work\\second' }),
    ).toBeNull()
  })

  it('列表读取失败显示错误，不伪装成空列表', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(500, {
          code: 'registry-corrupt',
          message: 'Dock 登记列表内容已损坏：同一目录不能登记为多个 Dock。原登记列表未被修改。',
        })
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')

    const error = await screen.findByTestId('dock-list-error')
    expect(error).toHaveTextContent('Dock 登记列表内容已损坏')
    expect(screen.queryByTestId('dock-list')).toBeNull()
  })

  it('取消登记只移除登记项，并明确目录与文件未删除', async () => {
    const user = userEvent.setup()
    const docks = [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/beta', path: 'D:\\projects\\beta' }]
    const { calls } = mockDockFetch((url, method, body) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry(docks))
      }
      if (url === '/api/docks' && method === 'DELETE') {
        const id = JSON.parse(body!).id as string
        return jsonResponse(200, dockRegistry(docks.filter(entry => entry.id !== id)))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')

    const removeButton = screen.getByRole('button', { name: '取消登记 C:\\work\\alpha' })
    await user.click(removeButton)
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    await user.click(screen.getByRole('button', { name: '保留登记' }))
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    await user.click(removeButton)
    await user.click(screen.getByRole('button', { name: '确认取消登记' }))

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'success')
    expect(feedback).toHaveTextContent('已取消登记：C:\\work\\alpha')
    expect(feedback).toHaveTextContent('目录与文件未删除')
    expect(
      screen.queryByRole('button', { name: '浏览 C:\\work\\alpha' }),
    ).toBeNull()
    expect(
      await screen.findByRole('button', { name: '浏览 D:\\projects\\beta' }),
    ).toBeVisible()

    const remove = calls.find((call) => call.url === '/api/docks' && call.method === 'DELETE')
    expect(remove).toBeDefined()
    expect(JSON.parse(remove!.body!)).toEqual({ id: 'test/alpha' })
  })

  it.each([
    { failure: '请求没有响应', reply: () => Promise.reject(new Error('connection reset')) },
    {
      failure: '成功响应遗漏未分组位置',
      reply: () => jsonResponse(200, {
        ...dockRegistry([{ id: 'test/new-project', path: 'E:\\work\\new-project' }]),
        groupOrder: [],
      }),
    },
  ])('$failure 时给出未确认反馈，不冒充成功或失败', async ({ reply }) => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, dockRegistry())
      }
      if (url === '/api/docks' && method === 'POST') {
        return reply()
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-empty')

    await user.click(screen.getByTestId('register-open'))
    await user.type(screen.getByTestId('dock-id'), 'test/new-project')
    await user.type(screen.getByLabelText('服务器目录路径'), 'E:\\work\\new-project')
    await user.click(screen.getByTestId('register-dock'))

    const feedback = await screen.findByTestId('dock-feedback')
    expect(feedback).toHaveAttribute('data-kind', 'error')
    expect(feedback).toHaveTextContent('无法确认')
    expect(feedback).not.toHaveTextContent('已登记')
    expect(
      screen.queryByRole('button', { name: '浏览 E:\\work\\new-project' }),
    ).toBeNull()
  })

  it('重新进入文件列表会重新读取后端列表，显示另一设备新增的登记', async () => {
    const user = userEvent.setup()
    const reads = [
      [{ id: 'test/alpha', path: 'C:\\work\\alpha' }],
      [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/from-phone', path: 'D:\\projects\\from-phone' }],
    ]
    let read = 0
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        const docks = reads[Math.min(read, reads.length - 1)]
        read += 1
        return jsonResponse(200, dockRegistry(docks))
      }
      return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
    })

    render(<App />)
    await clickMainTab(user, 'dock')
    await screen.findByTestId('dock-list')
    expect(
      screen.queryByRole('button', { name: '浏览 D:\\projects\\from-phone' }),
    ).toBeNull()

    await clickMainTab(user, 'agent')
    await clickMainTab(user, 'dock')

    expect(
      await screen.findByRole('button', { name: '浏览 D:\\projects\\from-phone' }),
    ).toBeVisible()
    expect(read).toBeGreaterThanOrEqual(2)
  })
})
