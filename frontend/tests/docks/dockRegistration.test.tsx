import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from '../../src/app/App'
import { clickMainTab } from '../support/navigation'
import type { DockRegistration } from '../../src/controllers/dockController'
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
    return jsonResponse(response.status, list)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('分组保存失败保留原组和编辑框，移走最后一个成员后恢复平铺', async () => {
  const user = userEvent.setup()
  const dock = { id: 'alpha', path: 'C:/alpha' }
  mockDockFetch((url, method, body) => {
    if (url === '/api/docks' && method === 'GET') return jsonResponse(200, { docks: [{ ...dock, group: '原组' }] })
    if (url === '/api/docks/group' && method === 'PUT') {
      if (JSON.parse(body!).group === null) return jsonResponse(200, { docks: [dock] })
      return jsonResponse(409, { code: 'write-failed', message: '无法保存登记列表' })
    }
    return jsonResponse(404, { code: 'unknown-endpoint', message: '未知请求' })
  })
  render(<App />)
  await clickMainTab(user, 'dock')
  await user.click(await screen.findByRole('button', { name: 'group：alpha（原组）' }))
  const dialog = within(screen.getByRole('dialog', { name: 'alpha · group' }))
  await user.type(dialog.getByLabelText('新组名'), '新组')
  await user.click(dialog.getByRole('button', { name: '保存新组名' }))
  expect(await dialog.findByRole('alert')).toHaveTextContent('无法保存登记列表')
  expect(dialog.getByLabelText('选择分组')).toHaveValue('原组')
  await user.selectOptions(dialog.getByLabelText('选择分组'), '')
  expect(await screen.findByRole('button', { name: 'group：alpha（未分组）' })).toBeEnabled()
  expect(within(screen.getByTestId('dock-list')).queryByRole('button', { expanded: true })).toBeNull()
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
    const docks = [
      { id: 'other/base', path: 'D:/other', group: 'Z' },
      { id: 'elsewhere', path: 'D:/elsewhere', group: '隐藏' },
      { id: 'team/base', path: 'D:/base', group: 'A' },
      { id: 'team/detached', path: 'D:/detached' },
      target,
    ]
    mockDockFetch(() => jsonResponse(200, { docks }), ({ path }) => path === target.path ? {
      path, repository: true, linkedWorktree: true, branch: 'feature', conflict: false,
      sourceCandidates: sources, merge: { kind: 'unset' },
    } : { path, repository: false, conflict: false })
    render(<App />)
    await clickMainTab(user, 'dock')
    await user.click(await screen.findByRole('button', { name: '设置来源 Dock' }))
    const dialog = within(screen.getByRole('dialog', { name: '选择来源 Dock' }))
    expect(dialog.getAllByRole('radio').map(input => input.getAttribute('value'))).toEqual(['other/base', 'team/base', 'team/detached'])
    expect(dialog.getByText('组：Z').parentElement).toHaveTextContent('other/base')
    expect(dialog.getByText('组：A').parentElement).toHaveTextContent('team/base')
    expect(dialog.getByText('未分组').parentElement).toHaveTextContent('team/detached')
    expect(dialog.queryByText('组：隐藏')).toBeNull()
  })

  it('键盘打开来源选择，按完整 ID 区分同名 Dock，改选与清除后刷新合入状态', async () => {
    const user = userEvent.setup()
    const { calls } = mockDockFetch((url, method, body) => {
      if (url === '/api/docks' && method === 'GET') return jsonResponse(200, { docks: [target] })
      if (url === '/api/docks/worktree/source' && method === 'PUT') {
        const { sourceDockId } = JSON.parse(body!)
        return jsonResponse(200, { docks: [sourceDockId ? { ...target, sourceDockId } : target] })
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
      if (url === '/api/docks' && method === 'GET') return jsonResponse(200, { docks })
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
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/beta', path: 'D:\\projects\\local-checkout' }],
        })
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
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'other/alpha', path: 'D:\\projects\\alpha' }],
        })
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
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }],
          creation: {
            available: true,
            parentDirectory: 'E:\\Developer\\bot-playground',
          },
        })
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
        return jsonResponse(200, {
          docks: [],
          creation: { available: false },
        })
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
        return jsonResponse(200, {
          docks: [],
          creation: {
            available: true,
            parentDirectory: 'E:\\Developer\\bot-playground',
          },
        })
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
      jsonResponse(200, {
        docks: [{ id: 'test/new-project', path: 'E:\\Developer\\bot-playground\\new-project' }],
        creation: {
          available: true,
          parentDirectory: 'E:\\Developer\\bot-playground',
        },
      }),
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
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }],
          creation: {
            available: true,
            parentDirectory: 'E:\\Developer\\bot-playground',
          },
        })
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
        return jsonResponse(200, { docks: [] })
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
      jsonResponse(200, { docks: [{ id: 'test/new-project', path: 'E:\\work\\new-project' }] }),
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

  it('非法路径被后端拒绝时显示明确失败，不显示成功也不改动列表', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, { docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }] })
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
        return jsonResponse(200, { docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }] })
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
    const { calls } = mockDockFetch((url, method, body) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/beta', path: 'D:\\projects\\beta' }],
        })
      }
      if (url === '/api/docks' && method === 'DELETE') {
        const id = JSON.parse(body!).id as string
        return jsonResponse(200, {
          docks: [{ id: 'test/alpha', path: 'C:\\work\\alpha' }, { id: 'test/beta', path: 'D:\\projects\\beta' }].filter(
            (entry) => entry.id !== id,
          ),
        })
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

  it('请求没有响应时给出未确认反馈，不冒充成功或失败', async () => {
    const user = userEvent.setup()
    mockDockFetch((url, method) => {
      if (url === '/api/docks' && method === 'GET') {
        return jsonResponse(200, { docks: [] })
      }
      if (url === '/api/docks' && method === 'POST') {
        return Promise.reject(new Error('connection reset'))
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
        return jsonResponse(200, { docks })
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
