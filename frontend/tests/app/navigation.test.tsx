import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '../../src/app/App'
import { createSseSessionFeed } from '../../src/sessions/sseSessionFeed'
import { FakeSessionEventSource, resetFakeEventSources } from '../support/fakeSessionEventSource'
import { emptyTaskCatalog } from '../support/taskCatalog'
import { clickMainTab } from '../support/navigation'

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetFakeEventSources()
})

function renderWithSessionFeed() {
  const source = new FakeSessionEventSource('/api/sessions/events')
  render(<App sessionFeed={createSseSessionFeed({ eventSourceFactory: () => source })} />)
  return () => act(() => source.emit('snapshot', {
    sessions: [],
    shutdown: { phase: 'none', serverTime: 1700000000000, monitoredAgentIds: [] },
    viewer: { epoch: 'shared', revision: 1, entries: [
      { id: 'offline', harness: 'pi', sessionId: 'saved', displayName: '离线会话', text: '', draftVersion: 0, annotations: [] },
    ] },
  }))
}

function mobileViewport(reducedMotion = false) {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', (query: string) => query.includes('max-width') ? media : { matches: reducedMotion && query.includes('prefers-reduced-motion') })
  return media
}

describe('App navigation', () => {
  it('opens Task first and returns there after reloading from Agent', async () => {
    const user = userEvent.setup()
    const page = render(<App />)
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['task', 'dock', 'agent', 'suite', 'brick'])
    await user.click(nav.getByRole('button', { name: '展开更多入口' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['task', 'dock', 'agent', 'suite', 'brick', 'scheduler', 'console', 'behavior', 'trigger', 'service', 'config', 'security', 'login'])
    expect(nav.getByRole('tab', { selected: true })).toHaveAccessibleName('task')
    expect(screen.getByRole('tabpanel', { name: 'task' })).toBeVisible()
    await user.click(nav.getByRole('tab', { name: 'console' }))
    expect(screen.getByRole('tabpanel', { name: '对话' })).toBeVisible()
    expect(nav.queryByRole('button', { name: '收起更多入口' })).toBeNull()
    expect(screen.getByRole('button', { name: 'chief' })).toBeVisible()
    await user.click(nav.getByRole('tab', { name: 'agent' }))
    expect(screen.getByTestId('panel-agent')).toBeVisible()
    page.unmount()
    render(<App />)
    expect(screen.getByRole('tabpanel', { name: 'task' })).toBeVisible()
    expect(screen.getByTestId('panel-agent')).not.toBeVisible()
    await user.click(screen.getByRole('button', { name: '收起更多入口' }))
    expect(screen.queryByRole('tab', { name: 'console' })).toBeNull()
  })

  it('skips the empty viewer slot and restores desktop keyboard access for an offline session', async () => {
    const user = userEvent.setup()
    const addOfflineSession = renderWithSessionFeed()
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    const move = async (key: string, name: string) => {
      await user.keyboard(`{${key}}`)
      expect(nav.getByRole('tab', { name, selected: true })).toHaveFocus()
    }
    nav.getByRole('tab', { name: 'task' }).focus()
    await move('ArrowDown', 'agent')
    await move('ArrowRight', 'agent')
    await move('ArrowLeft', 'agent')
    await move('ArrowDown', 'suite')
    await move('ArrowRight', 'brick')
    await move('ArrowUp', 'dock')
    await move('ArrowDown', 'brick')
    await move('Home', 'task')
    await move('ArrowDown', 'agent')
    addOfflineSession()
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['task', 'dock', 'agent', 'viewer', 'suite', 'brick'])
    await move('ArrowRight', 'viewer')
    await move('ArrowRight', 'agent')
    await move('ArrowLeft', 'viewer')
    await move('ArrowDown', 'brick')
    await move('ArrowDown', 'dock')
    await move('ArrowUp', 'brick')
    await move('Home', 'task')
    await move('End', 'brick')
    await user.click(nav.getByRole('button', { name: '展开更多入口' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'task', 'dock', 'agent', 'viewer', 'suite', 'brick', 'scheduler', 'console', 'behavior', 'trigger', 'service', 'config', 'security', 'login',
    ])
    nav.getByRole('tab', { name: 'brick' }).focus()
    await move('ArrowDown', 'console')
    await move('ArrowDown', 'trigger')
    await move('ArrowDown', 'config')
    await move('ArrowDown', 'login')
    await move('ArrowDown', 'dock')
    await move('ArrowLeft', 'task')
    await move('ArrowUp', 'security')
    await move('ArrowRight', 'login')
    await move('ArrowLeft', 'security')
    await move('ArrowUp', 'service')
    await move('ArrowUp', 'behavior')
    await move('ArrowUp', 'scheduler')
    await move('ArrowUp', 'suite')
    await move('End', 'login')
  })

  it.each(['desktop', 'mobile'])('shows Suite and Brick errors before opening the %s catalog and clears them on reload', async layout => {
    if (layout === 'mobile') mobileViewport()
    const user = userEvent.setup()
    const issues = {
      suites: [{ id: 'lab', message: '环境无法组合' }, { id: 'other', message: '其他引用失败' }],
      bricks: [{ id: 'tools', message: '无效服务', suites: ['lab', 'other'] }, { id: 'unused', message: '清单损坏', suites: [] }],
    }
    let reloaded = false
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(url)
      if (url === '/api/suite-definitions/issues') return Response.json(reloaded ? { suites: [], bricks: [] } : issues)
      if (url === '/api/suites') return Response.json({ suites: [], errors: reloaded ? [] : issues.suites })
      if (url === '/api/bricks') return Response.json({ bricks: [], errors: reloaded ? [] : issues.bricks })
      if (url === '/api/suite-definitions/reload' && init?.method === 'POST') {
        reloaded = true
        return Response.json({ suites: [], errors: [] })
      }
      return emptyTaskCatalog(url, init) ?? Response.json({}, { status: 404 })
    })
    render(<App />)
    if (layout === 'mobile') await user.click(screen.getByRole('button', { name: '展开导航' }))
    const tab = await screen.findByRole('tab', { name: 'suite', description: '配置错误 · 2' })
    const brick = screen.getByRole('tab', { name: 'brick', description: '配置错误 · 2' })
    expect(within(tab).getByText('2')).toBeVisible()
    expect(within(brick).getByText('2')).toBeVisible()
    if (layout === 'mobile') {
      const menu = screen.getByRole('button', { name: '收起导航' })
      expect(menu).not.toHaveAccessibleDescription()
      expect(menu).not.toHaveTextContent(/配置错误|\d/)
    }
    expect(calls).not.toContain('/api/bricks')
    expect(calls).not.toContain('/api/suites')
    expect(reloaded).toBe(false)
    await clickMainTab(user, 'suite')
    await user.click(await screen.findByText('配置错误 · 2'))
    expect(screen.getByRole('button', { name: '修复 lab' })).toBeVisible()
    expect(screen.getByText('环境无法组合')).toBeVisible()
    expect(screen.queryByText('无效服务')).toBeNull()
    await clickMainTab(user, 'brick')
    expect(await screen.findByRole('region', { name: '定义错误' })).toHaveTextContent('定义错误 · 2')
    expect(screen.queryByRole('button', { name: '修复 lab' })).toBeNull()
    expect(screen.getByText('unused')).toBeVisible()
    expect(screen.getByText('无效服务')).toBeVisible()
    expect(screen.getByText('引用 Suite：lab、other')).toBeVisible()
    expect(screen.getByText('暂无 Suite 引用。')).toBeVisible()
    if (layout === 'mobile') await user.click(screen.getByRole('button', { name: '更多操作' }))
    await user.click(screen.getByRole('button', { name: '重新加载定义' }))
    expect(await screen.findByText(/已重新加载 Suite 和 Brick 定义/)).toHaveTextContent(/setup\.toml.*config\.toml.*重启服务/)
    if (layout === 'mobile') await user.click(screen.getByRole('button', { name: '展开导航' }))
    for (const name of ['suite', 'brick']) {
      const entry = screen.getByRole('tab', { name })
      await vi.waitFor(() => expect(entry).not.toHaveAccessibleDescription())
      expect(within(entry).queryByText('2')).toBeNull()
    }
    expect(screen.queryByText(/配置错误/)).toBeNull()
  })

  it('wraps across the full mobile menu and restores focus after keyboard activation and Escape', async () => {
    mobileViewport(true)
    const user = userEvent.setup()
    const addOfflineSession = renderWithSessionFeed()
    const menu = () => screen.getByRole('button', { name: '展开导航' })
    const expectClosed = () => {
      expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull()
      expect(menu()).toHaveFocus()
    }
    expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeVisible()
    menu().focus()
    await user.keyboard('{Enter}')
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'task', 'dock', 'agent', 'suite', 'brick', 'scheduler', 'console', 'behavior', 'trigger', 'service', 'config', 'security', 'login',
    ])
    expect(nav.getByRole('tab', { selected: true, name: 'task' })).toHaveFocus()
    const move = async (key: string, name: string) => {
      await user.keyboard(`{${key}}`)
      expect(nav.getByRole('tab', { selected: true, name })).toHaveFocus()
    }
    await move('ArrowDown', 'dock')
    await move('ArrowDown', 'agent')
    await move('ArrowDown', 'suite')
    await move('ArrowUp', 'agent')
    await move('Home', 'task')
    addOfflineSession()
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'task', 'dock', 'agent', 'viewer', 'suite', 'brick', 'scheduler', 'console', 'behavior', 'trigger', 'service', 'config', 'security', 'login',
    ])
    await move('ArrowLeft', 'login')
    await move('ArrowRight', 'task')
    await move('ArrowUp', 'login')
    await move('ArrowDown', 'task')
    await move('End', 'login')
    await move('Home', 'task')
    await user.tab()
    expect(nav.getByRole('tab', { name: 'dock' })).toHaveFocus()
    await user.keyboard(' ')
    expectClosed()
    expect(screen.getByTestId('panel-files')).toBeVisible()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('tab', { name: 'dock', selected: true })).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowRight}{Enter}')
    expectClosed()
    expect(screen.getByRole('tabpanel', { name: 'viewer' })).toBeVisible()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('tab', { name: 'viewer', selected: true })).toHaveFocus()
    await user.keyboard('{Escape}')
    expectClosed()
    expect(screen.getByRole('tabpanel', { name: 'viewer' })).toBeVisible()
  })

  it('opens an Agent history link directly and focuses Agent when the menu is opened', async () => {
    mobileViewport()
    window.history.replaceState(null, '', '/#agent/history/alpha')
    const user = userEvent.setup()
    render(<App />)
    expect(screen.getByTestId('panel-agent')).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Agent 历史', selected: true })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '展开导航' }))
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(nav.getByRole('tab', { name: 'agent', selected: true })).toHaveFocus()
    await act(async () => {
      const returned = Promise.withResolvers<PopStateEvent>()
      window.addEventListener('popstate', returned.resolve, { once: true })
      window.history.back()
      await returned.promise
    })
    expect(screen.getByRole('button', { name: '展开导航' })).toHaveFocus()
    expect(window.location.hash).toBe('#agent/history/alpha')
  })

  it('closes the mobile drawer at desktop width without replacing the current page or changing the URL', async () => {
    window.history.replaceState(null, '', '/?other=keep#anchor')
    const media = mobileViewport()
    const resize = (mobile: boolean) => act(() => {
      media.matches = mobile
      media.dispatchEvent(new Event('change'))
    })
    const user = userEvent.setup()
    render(<App />)
    await clickMainTab(user, 'dock')
    await user.click(screen.getByRole('button', { name: '展开导航' }))
    expect(screen.getByRole('button', { name: '收起导航' })).toBeVisible()
    resize(false)
    expect(screen.queryByRole('button', { name: /导航$/ })).toBeNull()
    expect(screen.getByRole('tab', { name: 'dock', selected: true })).toBeVisible()
    expect(screen.queryByRole('tab', { name: 'behavior' })).toBeNull()
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    resize(true)
    expect(screen.getByRole('button', { name: '展开导航' })).toBeVisible()
    expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull()
    expect(screen.getByTestId('panel-files')).toBeVisible()
    expect(window.location.search).toBe('?other=keep')
    expect(window.location.hash).toBe('#anchor')
  })

  it('shows manual shutdown only on Service and keeps the scheduler subview accessible', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('button', { name: '展开更多入口' }))
    await user.click(screen.getByRole('tab', { name: 'behavior' }))
    await user.click(screen.getByRole('tab', { name: 'service' }))
    expect(screen.getByRole('tabpanel', { name: 'service' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Service' })).toBeVisible()
    expect(screen.queryByTestId('shutdown-button')).toBeNull()
    await user.click(screen.getByRole('button', { name: '更多操作' }))
    expect(screen.getByRole('button', { name: '关闭主机…' })).toBeEnabled()
    await user.click(screen.getByRole('tab', { name: 'behavior' }))
    expect(screen.queryByTestId('shutdown-button')).toBeNull()
    expect(screen.getByTestId('panel-scheduler')).toBeVisible()
    expect(screen.getByRole('tab', { name: 'behavior' })).toHaveFocus()
    expect(screen.getByRole('region', { name: '共享 Behavior 列表' })).toBeVisible()
  })

  it('keeps the application brand and the active page heading on desktop', () => {
    render(<App />)
    expect(screen.getByText('Pi-Argonauts', { exact: true })).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeVisible()
  })
})
