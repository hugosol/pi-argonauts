import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '../../src/app/App'
import { clickMainTab } from '../support/navigation'
import { emptyTaskCatalog } from '../support/taskCatalog'
import { createSseSessionFeed } from '../../src/sessions/sseSessionFeed'
import { FakeSessionEventSource, resetFakeEventSources } from '../support/fakeSessionEventSource'

/** wire 形状的会话视图。 */
function wireSession(agentId: string, sessionName: string, overrides: Record<string, unknown> = {}) {
  return {
    agentId,
    sessionId: `native-${agentId}`,
    sessionName,
    displayName: sessionName,
    cwd: `E:\\Developer\\myhub\\${agentId}`,
    model: 'claude-sonnet-4-5',
    online: true,
    state: 'working',
    ...overrides,
  }
}

/** 一帧 `snapshot` 的载荷：会话快照 + **同一帧**里的权威关机状态（真实后端两半都带）。 */
function snapshot(sessions: unknown[]) {
  return {
    sessions,
    shutdown: { phase: 'none', monitoredAgentIds: [] as string[], serverTime: Date.now() },
  }
}

beforeEach(() => {
  resetFakeEventSources()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('主界面接线（真实 SSE 数据源）', () => {
  it('keeps same-Agent native cards independent through status changes and unregister', async () => {
    const feed = createSseSessionFeed({ eventSourceFactory: url => new FakeSessionEventSource(url) })
    render(<App sessionFeed={feed} />)
    await clickMainTab(userEvent.setup(), 'agent')
    const source = FakeSessionEventSource.instances.at(-1)!
    const root = wireSession('shared-agent', 'Root session', { harness: 'omp', sessionId: 'root-native', business: false })
    const fork = wireSession('shared-agent', 'Fork session', { harness: 'omp', sessionId: 'fork-native', business: false })
    act(() => source.emit('snapshot', snapshot([root, fork])))
    expect(screen.getAllByTestId('session-card')).toHaveLength(2)
    const card = (name: string) => within(screen.getByText(name).closest('article')!)
    const user = userEvent.setup()
    await user.click(card('Root session').getByTestId('session-details-toggle'))
    await user.click(card('Fork session').getByTestId('session-details-toggle'))
    expect(card('Root session').getByTestId('session-native-id')).toHaveTextContent('root-native')
    expect(card('Fork session').getByTestId('session-native-id')).toHaveTextContent('fork-native')
    act(() => source.emit('upsert', { session: { ...fork, state: 'awaiting-input' } }))
    expect(card('Root session').getByTestId('session-state')).toHaveTextContent('工作中')
    expect(card('Fork session').getByTestId('session-state')).toHaveTextContent('等待用户输入')
    act(() => source.emit('shutdown', { shutdown: { phase: 'none', serverTime: 0, monitoredAgentIds: ['shared-agent'] } }))
    expect(card('Fork session').getByTestId('monitor-note')).toHaveTextContent('正在等待其他被监听会话')
    act(() => source.emit('upsert', { session: { ...fork, sessionName: 'Renamed', displayName: 'Renamed' } }))
    expect(card('Renamed').getByTestId('session-native-id')).toHaveTextContent('fork-native')
    act(() => source.emit('upsert', { session: { ...fork, sessionName: null, displayName: 'Launch name' } }))
    expect(card('Launch name').getByTestId('session-native-id')).toHaveTextContent('fork-native')
    expect(screen.queryByText('Renamed')).not.toBeInTheDocument()
    act(() => source.emit('remove', { agentId: 'shared-agent', sessionId: 'fork-native', harness: 'omp' }))
    expect(screen.queryByText('Launch name')).not.toBeInTheDocument()
    expect(card('Root session').getByTestId('session-state')).toHaveTextContent('工作中')
  })

  it('定位只使用选中登记的宿主、原生身份和本次定位凭据，不按同名标题回退或打开 viewer', async () => {
    const calls: unknown[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const catalog = emptyTaskCatalog(input, init)
      if (catalog) return catalog
      calls.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) })
      if (calls.length === 1) return Response.json({ code: 'stale-session', message: '会话已切换，无法定位。' }, { status: 409 })
      return Response.json({ focused: true })
    })
    const feed = createSseSessionFeed({ eventSourceFactory: url => new FakeSessionEventSource(url) })
    render(<App sessionFeed={feed} />)
    const user = userEvent.setup()
    await clickMainTab(user, 'agent')
    const source = FakeSessionEventSource.instances.at(-1)!
    const pi = wireSession('shared', 'Pi 原名', { harness: 'pi', sessionId: 'native', herdrTabTitle: '同名', focusId: 'pi-a' })
    const omp = { ...pi, harness: 'omp', displayName: '同名', focusId: 'omp-b' }
    act(() => source.emit('snapshot', snapshot([pi, omp])))
    act(() => source.emit('upsert', { session: { ...pi, displayName: 'Pi 新名' } }))
    const row = within(screen.getByText('Pi 新名').closest('article')!)
    const other = within(screen.getAllByTestId('session-card')[1])
    expect(row.getByText('同名')).toBeVisible()
    expect(other.getAllByText('同名')).toHaveLength(1)
    act(() => source.fail())
    expect(row.getByText('同名')).toBeVisible()
    expect(row.queryByTestId('session-focus')).toBeNull()
    act(() => source.emit('snapshot', snapshot([pi, omp])))
    await user.click(row.getByTestId('session-details-toggle'))
    expect(calls).toEqual([])
    await user.click(row.getByRole('button', { name: /定位服务主机上的 Herdr/ }))
    expect(await row.findByRole('alert')).toHaveTextContent('会话已切换，无法定位。')
    expect(other.queryByRole('alert')).toBeNull()
    expect(calls).toEqual([{ url: '/api/sessions/focus', method: 'POST', body: { harness: 'pi', sessionId: 'native', focusId: 'pi-a' } }])
    act(() => source.emit('upsert', { session: { ...pi, focusId: 'pi-next' } }))
    await user.click(row.getByTestId('session-focus'))
    expect(await row.findByText('已定位服务主机上的 Herdr Tab。')).toBeVisible()
    expect(row.queryByRole('alert')).toBeNull()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ url: '/api/sessions/focus', method: 'POST', body: { harness: 'pi', sessionId: 'native', focusId: 'pi-next' } })
    expect(row.getByTestId('session-details-toggle')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('tab-agent')).toHaveAttribute('aria-selected', 'true')
    act(() => source.emit('upsert', { session: { ...pi, online: false, focusId: undefined } }))
    expect(row.getByText('同名')).toBeVisible()
    expect(row.queryByTestId('session-focus')).toBeNull()
    expect(row.queryByText(/已定位服务主机/)).toBeNull()
  })

  it('定位期间登记被移除时，保留原目标的拒绝原因，不把结果归到新会话', async () => {
    let finish!: (response: Response) => void
    const response = new Promise<Response>(resolve => { finish = resolve })
    const requests: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const catalog = emptyTaskCatalog(input, init)
      if (catalog) return catalog
      requests.push(String(input))
      return response
    })
    const feed = createSseSessionFeed({ eventSourceFactory: url => new FakeSessionEventSource(url) })
    render(<App sessionFeed={feed} />)
    const user = userEvent.setup()
    await clickMainTab(user, 'agent')
    const source = FakeSessionEventSource.instances.at(-1)!
    const original = wireSession('shared', '原会话', { harness: 'omp', herdrTabTitle: '原始标题', focusId: 'old' })
    act(() => source.emit('snapshot', snapshot([original])))
    const locate = screen.getByTestId('session-focus')
    await user.click(locate)
    await user.click(locate)
    act(() => source.emit('snapshot', snapshot([{ ...original, sessionId: 'replacement', displayName: '新会话', focusId: 'new' }])))
    await act(async () => finish(Response.json({ code: 'unknown-session', message: '登记已失效。' }, { status: 404 })))
    expect(await screen.findByRole('alert')).toHaveTextContent('原会话：登记已失效。')
    expect(within(screen.getByTestId('session-card')).queryByRole('alert')).toBeNull()
    expect(requests).toEqual(['/api/sessions/focus'])
  })

  it('打开即实况：帧驱动会话列表收敛，断线保留快照并标过期，重连后自动对齐', async () => {
    // 组件不得直接依赖全局 EventSource：真用它就当场抛错。真实接线走注入的工厂，默认工厂只在
    // `main.tsx` 的运行时里生效。
    vi.stubGlobal(
      'EventSource',
      class {
        constructor() {
          throw new Error('组件不得直接使用全局 EventSource')
        }
      },
    )

    const feed = createSseSessionFeed({
      eventSourceFactory: (url) => new FakeSessionEventSource(url),
    })
    const user = userEvent.setup()
    const { unmount } = render(<App sessionFeed={feed} />)
    await clickMainTab(user, 'agent')

    const source = FakeSessionEventSource.instances.at(-1)!
    expect(source.url).toBe('/api/sessions/events')
    // 还没有帧时是引导空态。
    expect(screen.getByTestId('sessions-empty')).toBeInTheDocument()

    act(() => {
      source.emit('snapshot', snapshot([wireSession('a', '会话甲'), wireSession('b', '会话乙')]))
    })
    expect(screen.queryByTestId('sessions-empty')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('session-card')).toHaveLength(2)
    expect(screen.queryByTestId('connection-banner')).not.toBeInTheDocument()

    // 增量把「会话甲」推到等待用户输入：等待组置顶，页面从未被刷新；tab 不因此出现任何提示。
    act(() => {
      source.emit('upsert', { session: wireSession('a', '会话甲', { state: 'awaiting-input' }) })
    })
    expect(screen.getByTestId('waiting-group')).toBeInTheDocument()

    // 断线：保留最后一帧（不出现空列表闪烁），并在会话列表内标注可能过期。
    act(() => source.fail())
    expect(screen.getByTestId('connection-banner')).toBeInTheDocument()
    expect(screen.getAllByTestId('session-card')).toHaveLength(2)
    expect(screen.getByTestId('waiting-group-heading')).toBeVisible()
    expect(screen.getAllByTestId('session-name')[0]).toHaveTextContent('会话甲')

    // 浏览器自行重连：首帧快照即收敛——注销的「会话乙」消失、新会话出现，降级标记收回。
    act(() => {
      source.open()
      source.emit(
        'snapshot',
        snapshot([wireSession('a', '会话甲', { state: 'awaiting-input' }), wireSession('c', '会话丙')]),
      )
    })
    expect(screen.queryByTestId('connection-banner')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('session-name').map((name) => name.textContent)).toEqual(['会话甲', '会话丙'])

    // 卸载页面即断开长连接：不留后台连接。
    unmount()
    expect(source.closed).toBe(true)
  })
})
