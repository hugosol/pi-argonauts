import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '../../src/app/App'
import { emptyTaskCatalog } from '../support/taskCatalog'
import { clickMainTab } from '../support/navigation'

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  localStorage.clear()
})

afterEach(() => { vi.unstubAllGlobals() })

function mobileViewport() {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', (query: string) => query.includes('max-width') ? media : { matches: false })
  return media
}

describe('App navigation', () => {
  it('opens Task first and returns there after reloading from Agent', async () => {
    const user = userEvent.setup()
    const page = render(<App />)
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['task', 'dock', 'agent', 'viewer', 'suite', 'brick'])
    await user.click(nav.getByRole('button', { name: '展开更多入口' }))
    expect(nav.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['task', 'dock', 'agent', 'viewer', 'suite', 'brick', 'scheduler', 'console', 'behavior', 'trigger', 'service', 'config'])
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

  it('wraps within desktop rows and visible columns before and after expanding', async () => {
    const user = userEvent.setup()
    render(<App />)
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    const move = async (key: string, name: string) => {
      await user.keyboard(`{${key}}`)
      expect(nav.getByRole('tab', { name, selected: true })).toHaveFocus()
    }
    nav.getByRole('tab', { name: 'task' }).focus()
    await move('ArrowDown', 'agent')
    await move('ArrowRight', 'viewer')
    await move('ArrowRight', 'agent')
    await move('ArrowLeft', 'viewer')
    await move('ArrowDown', 'brick')
    await move('ArrowDown', 'dock')
    await move('ArrowUp', 'brick')
    await move('Home', 'task')
    await move('End', 'brick')
    await user.click(nav.getByRole('button', { name: '展开更多入口' }))
    nav.getByRole('tab', { name: 'brick' }).focus()
    await move('ArrowDown', 'console')
    await move('ArrowDown', 'trigger')
    await move('ArrowDown', 'config')
    await move('ArrowDown', 'dock')
    await move('ArrowLeft', 'task')
    await move('ArrowUp', 'service')
    await move('ArrowUp', 'behavior')
    await move('ArrowUp', 'scheduler')
    await move('ArrowUp', 'suite')
    await move('End', 'config')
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
    const count = layout === 'mobile' ? '4' : '2'
    const tab = await screen.findByRole('tab', { name: 'suite', description: '配置错误 · ' + count })
    expect(within(tab).getByText(count)).toBeVisible()
    const brick = screen.queryByRole('tab', { name: 'brick' })
    if (layout === 'desktop') expect(brick).toHaveAccessibleDescription('配置错误 · 2')
    else expect(brick).toBeNull()
    expect(calls).not.toContain('/api/bricks')
    expect(calls).not.toContain('/api/suites')
    expect(reloaded).toBe(false)
    await clickMainTab(user, 'suite')
    await user.click(await screen.findByText('配置错误 · ' + count))
    expect(screen.getByRole('button', { name: '修复 lab' })).toBeVisible()
    expect(screen.getByText('环境无法组合')).toBeVisible()
    if (layout === 'desktop') {
      expect(screen.queryByText('无效服务')).toBeNull()
      await clickMainTab(user, 'brick')
      expect(await screen.findByRole('region', { name: '定义错误' })).toHaveTextContent('定义错误 · 2')
      expect(screen.queryByRole('button', { name: '修复 lab' })).toBeNull()
      expect(screen.getByText('unused')).toBeVisible()
    } else {
      expect(screen.getByText('Brick · tools')).toBeVisible()
      expect(screen.getByText('Brick · unused')).toBeVisible()
    }
    expect(screen.getByText('无效服务')).toBeVisible()
    expect(screen.getByText('引用 Suite：lab、other')).toBeVisible()
    expect(screen.getByText('暂无 Suite 引用。')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重新加载定义' }))
    expect(await screen.findByText(/已重新加载 Suite 和 Brick 定义/)).toHaveTextContent(/setup\.toml.*config\.toml.*重启服务/)
    await vi.waitFor(() => expect(tab).not.toHaveAccessibleDescription())
    expect(tab).toHaveAccessibleName('suite')
    expect(within(tab).queryByText(count)).toBeNull()
    if (brick) expect(brick).not.toHaveAccessibleDescription()
    expect(screen.queryByText(/配置错误/)).toBeNull()
  })

  it('retains native keyboard activation and wraps through visible mobile entries', async () => {
    mobileViewport()
    const user = userEvent.setup()
    render(<App />)
    screen.getByRole('tab', { name: 'task' }).focus()
    await user.tab()
    expect(screen.getByRole('tab', { name: 'dock' })).toHaveFocus()
    await user.keyboard(' ')
    expect(screen.getByTestId('panel-files')).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'agent' })).toHaveFocus()
    expect(screen.getByTestId('panel-agent')).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'viewer', selected: true })).toHaveFocus()
    expect(screen.getByRole('tabpanel', { name: 'viewer' })).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'suite' })).toHaveFocus()
    expect(screen.queryByRole('tabpanel', { name: 'viewer' })).toBeNull()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'task' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'suite' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'task' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'suite' })).toHaveAttribute('aria-selected', 'true')
  })

  it('switches groups only from a deliberate navigation-strip swipe and remembers each group selection', async () => {
    mobileViewport()
    const user = userEvent.setup()
    render(<App />)
    const nav = screen.getByRole('navigation', { name: '主导航' })
    Object.defineProperty(nav.querySelector('.layout-nav-viewport'), 'clientWidth', { value: 300 })
    const swipe = (target: HTMLElement, from: number, to: number) => {
      fireEvent.touchStart(target, { touches: [{ identifier: 1, clientX: from, clientY: 20 }] })
      fireEvent.touchMove(target, { touches: [{ identifier: 1, clientX: to, clientY: 20 }] })
      fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 1, clientX: to, clientY: 20 }] })
    }
    await user.click(screen.getByRole('tab', { name: 'dock' }))
    swipe(screen.getByTestId('panel-files'), 20, 200)
    swipe(nav, 280, 181)
    expect(screen.getByRole('tab', { name: 'dock' })).toHaveAttribute('aria-selected', 'true')
    swipe(nav, 280, 190)
    expect(screen.getByRole('tab', { name: 'dock' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.touchStart(nav, { touches: [{ identifier: 1, clientX: 20, clientY: 20 }] })
    fireEvent.touchCancel(nav)
    fireEvent.touchEnd(nav, { touches: [], changedTouches: [{ identifier: 1, clientX: 200, clientY: 20 }] })
    swipe(nav, 20, 200)
    expect(screen.queryByRole('tab', { name: 'scheduler' })).toBeNull()
    swipe(nav, 280, 180)
    expect(within(nav).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['scheduler', 'console', 'behavior', 'trigger'])
    expect(within(nav).getByRole('tab', { selected: true })).toHaveAccessibleName('scheduler')
    await user.click(screen.getByRole('tab', { name: 'trigger' }))
    swipe(nav, 280, 20)
    expect(within(nav).getByRole('tab', { selected: true })).toHaveAccessibleName('service')
    screen.getByRole('tab', { name: 'service' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'config' })).toHaveFocus()
    expect(screen.getByRole('tabpanel', { name: 'config' })).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'service' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'config' })).toHaveFocus()
    swipe(nav, 280, 20)
    expect(within(nav).getByRole('tab', { selected: true })).toHaveAccessibleName('config')
    swipe(nav, 20, 120)
    expect(within(nav).getByRole('tab', { selected: true })).toHaveAccessibleName('trigger')
    swipe(nav, 20, 120)
    expect(screen.getByRole('tab', { name: 'dock' })).toHaveAttribute('aria-selected', 'true')
    swipe(nav, 280, 180)
    swipe(nav, 280, 180)
    expect(screen.getByRole('tab', { name: 'config' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens an Agent history deep link with its own mobile group selected', () => {
    mobileViewport()
    window.history.replaceState(null, '', '/#agent/history/alpha')
    render(<App />)
    const nav = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(nav.getByRole('tab', { selected: true })).toHaveAccessibleName('agent')
    expect(nav.getByRole('tab', { name: 'task' })).toBeVisible()
    expect(screen.getByTestId('panel-agent')).toBeVisible()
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
    await user.click(screen.getByRole('tab', { name: 'dock' }))
    const dock = screen.getByTestId('panel-files')
    await user.click(screen.getByRole('button', { name: '展开导航' }))
    expect(screen.getByRole('button', { name: '收起导航' })).toBeVisible()
    resize(false)
    expect(screen.queryByRole('button', { name: /导航$/ })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'behavior' })).toBeNull()
    expect(screen.getByRole('main')).not.toHaveAttribute('inert')
    resize(true)
    expect(screen.getByRole('button', { name: '展开导航' })).toBeVisible()
    expect(screen.queryByRole('tab', { name: 'behavior' })).toBeNull()
    expect(screen.getByTestId('panel-files')).toBe(dock)
    expect(dock).toBeVisible()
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

  it('keeps the application brand and the active page heading', () => {
    render(<App />)
    expect(screen.getByText('Pi-Argonauts', { exact: true })).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeVisible()
  })
})
