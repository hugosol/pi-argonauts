import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import App from '../../src/app/App'
import AuthenticatedApp from '../../src/app/AuthenticatedApp'
import { SecurityPanel } from '../../src/security/SecurityPanel'
import { apiFetch, getToken, setToken, TOKEN_KEY } from '../../src/security/client'
import { observeLogin, type LoginState } from '../../src/security/login'
import { clickMainTab } from '../support/navigation'
import { emptyTaskCatalog } from '../support/taskCatalog'

const login = { id: 'current', local: true, temporary: false, configOnly: false }
const remote = { mode: 'off', active: false, origin: null, port: 8443, message: '' }
const current = { id: login.id, kind: 'browser', label: '桌面', createdAt: 1750000000, lastUsedAt: 1750000010 }
let stop: (() => void) | undefined

afterEach(() => {
  stop?.()
  stop = undefined
  window.history.replaceState(null, '', '/')
  localStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(TOKEN_KEY)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('removes only login fragments before exchange and waits for /me before opening temporary configuration', async () => {
  window.history.replaceState(null, '', '/?source=terminal#login=one-use')
  const result = Promise.withResolvers<Response>()
  const requests: string[] = []
  let fragment: string | undefined
  let bearer: string | null = null
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(url)
    if (url === '/api/security/exchange') {
      fragment = location.hash
      if (JSON.parse(String(init.body)).token !== 'one-use') return new Response(null, { status: 401 })
      return Response.json({ token: 'web_temporary', temporary: true })
    }
    if (url === '/api/security/me') {
      bearer = new Headers(init.headers).get('Authorization')
      return result.promise
    }
    if (url === '/api/config/source') return Response.json({ diagnostics: [], files: [] })
    if (url === '/api/config/environment') return Response.json({
      running: false, checkedAt: null, confirmation: null, dependencies: [], bricks: [], errors: [],
    })
    if (url === '/api/security/logout') return new Response(null, { status: 204 })
    throw new Error(`Unexpected API ${url}`)
  })
  const page = render(null)
  stop = observeLogin(state => page.rerender(state.kind === 'ready' ? <AuthenticatedApp login={state.login} /> : null))
  expect(fragment).toBe('')
  expect(location.search).toBe('?source=terminal')
  await waitFor(() => expect(bearer).toBe('Bearer web_temporary'))
  expect(requests).toEqual(['/api/security/exchange', '/api/security/me'])
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
  expect(sessionStorage.getItem(TOKEN_KEY)).toBe('web_temporary')
  await act(async () => result.resolve(Response.json({ ...login, temporary: true, configOnly: true })))
  expect(await screen.findByText('仅配置模式')).toBeVisible()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(requests.filter(url => !url.startsWith('/api/security/') && !url.startsWith('/api/config/'))).toEqual([])
  await userEvent.setup().click(screen.getByRole('button', { name: '退出当前登录' }))
  await waitFor(() => expect(screen.queryByText('仅配置模式')).toBeNull())
  expect(getToken()).toBeNull()
})

it('does not request private data without a login and exchanges a replacement link in the same tab', async () => {
  window.history.replaceState(null, '', '/#agent/history/alpha')
  const fetch = vi.fn(async () => Response.json({ message: 'expired' }, { status: 401 }))
  vi.stubGlobal('fetch', fetch)
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  expect(location.hash).toBe('#agent/history/alpha')
  expect(display).toHaveBeenLastCalledWith({ kind: 'out' })
  expect(fetch).not.toHaveBeenCalled()
  window.history.replaceState(null, '', '/#login=expired')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(location.hash).toBe('')
  await waitFor(() => expect(display).toHaveBeenLastCalledWith({ kind: 'out', message: expect.stringContaining('已过期') }))
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('times out /me after five seconds and ignores a late 401 while the next check succeeds', async () => {
  vi.useFakeTimers()
  setToken('web_active')
  const stale = Promise.withResolvers<Response>()
  const fetch = vi.fn<typeof window.fetch>().mockReturnValueOnce(stale.promise).mockResolvedValueOnce(Response.json(login))
  vi.stubGlobal('fetch', fetch)
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  const signal = fetch.mock.calls[0][1]?.signal
  await vi.advanceTimersByTimeAsync(4_999)
  expect(signal?.aborted).toBe(false)
  expect(display).toHaveBeenLastCalledWith({ kind: 'checking' })
  await vi.advanceTimersByTimeAsync(1)
  expect(signal?.aborted).toBe(true)
  expect(display).toHaveBeenLastCalledWith({ kind: 'retrying', retry: 1 })
  await vi.advanceTimersByTimeAsync(1_999)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(display).toHaveBeenLastCalledWith({ kind: 'ready', login })
  stale.resolve(new Response(null, { status: 401 }))
  await vi.advanceTimersByTimeAsync(7_000)
  expect(getToken()).toBe('web_active')
  expect(display).toHaveBeenLastCalledWith({ kind: 'ready', login })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('stops after five retries and resets the budget on reconnect without replaying the link', async () => {
  vi.useFakeTimers()
  window.history.replaceState(null, '', '/#login=one-use')
  const requests: string[] = []
  let offline = true
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    if (url === '/api/security/exchange') return Response.json({ token: 'web_active', temporary: false })
    if (offline) throw new TypeError('Failed to fetch')
    return Response.json(login)
  })
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(requests).toEqual(['/api/security/exchange', ...Array(6).fill('/api/security/me')])
  const failed = display.mock.lastCall?.[0]
  if (failed?.kind !== 'failed') throw new Error('Expected manual reconnect')
  failed.reconnect()
  await vi.advanceTimersByTimeAsync(0)
  expect(display).toHaveBeenLastCalledWith({ kind: 'retrying', retry: 1 })
  offline = false
  await vi.advanceTimersByTimeAsync(2_000)
  expect(display).toHaveBeenLastCalledWith({ kind: 'ready', login })
  expect(requests.slice(7)).toEqual(['/api/security/me', '/api/security/me'])
})

it('does not replay an exchange that failed before returning a token', async () => {
  vi.useFakeTimers()
  window.history.replaceState(null, '', '/#login=one-use')
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
  vi.stubGlobal('fetch', fetch)
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(display).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'out' }))
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('cancels a scheduled retry when another tab replaces the login and ignores reconnect after logout', async () => {
  vi.useFakeTimers()
  setToken('web_active')
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
  vi.stubGlobal('fetch', fetch)
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(display).toHaveBeenLastCalledWith({ kind: 'retrying', retry: 1 })
  setToken('web_second')
  window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY }))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fetch).toHaveBeenCalledTimes(7)
  const failed = display.mock.lastCall?.[0]
  if (failed?.kind !== 'failed') throw new Error('Expected manual reconnect')
  setToken(null)
  window.dispatchEvent(new Event('argo-unauthorized'))
  failed.reconnect()
  await vi.advanceTimersByTimeAsync(7_000)
  expect(fetch).toHaveBeenCalledTimes(7)
  expect(display).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'out' }))
})

it.each([401, 403, 503, 200])('does not retry /me after HTTP %i with an invalid response', async status => {
  vi.useFakeTimers()
  setToken('web_active')
  const fetch = vi.fn(async () => new Response('not JSON', { status }))
  vi.stubGlobal('fetch', fetch)
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(display).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'out' }))
  expect(fetch).toHaveBeenCalledTimes(1)
  if (status === 401) expect(getToken()).toBeNull()
})

it.each([null, {}, { ...login, configOnly: 'false' }, { ...login, temporary: true }])('refuses unconfirmed or inconsistent startup mode %#', async value => {
  setToken('web_active')
  vi.stubGlobal('fetch', async () => Response.json(value))
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await waitFor(() => expect(display).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'out' })))
  expect(display).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'ready' }))
})

it('unmounts a revoked login and ignores a stale /me response after cross-tab logout', async () => {
  setToken('web_active')
  const stale = Promise.withResolvers<Response>()
  let initial = true
  vi.stubGlobal('fetch', async (url: string) => {
    if (url !== '/api/security/me') return new Response(null, { status: 401 })
    if (!initial) return stale.promise
    initial = false
    return Response.json(login)
  })
  const display = vi.fn<(state: LoginState) => void>()
  stop = observeLogin(display)
  await waitFor(() => expect(display).toHaveBeenLastCalledWith({ kind: 'ready', login }))
  await apiFetch('/api/tasks')
  expect(getToken()).toBeNull()
  expect(display).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'out' }))
  setToken('web_second')
  window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY }))
  expect(display).toHaveBeenLastCalledWith({ kind: 'checking' })
  setToken(null)
  window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY }))
  await act(async () => stale.resolve(Response.json(login)))
  expect(display).toHaveBeenLastCalledWith({ kind: 'out' })
})

it('keeps the saved remote mode on validation errors, then reports a saved but unavailable entry until rechecked', async () => {
  const user = userEvent.setup()
  const origin = 'https://device.example:8443'
  const tailscale = { ...remote, mode: 'tailscale', origin }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/security/credentials') return Response.json({ credentials: [current] })
    if (url === '/api/security/remote/refresh') return Response.json({ ...tailscale, active: true })
    if (url === '/api/security/remote') {
      if (init?.method !== 'PUT') return Response.json(remote)
      const body = JSON.parse(String(init.body))
      if (body.mode === 'custom') return Response.json({ message: '来源不应含路径' }, { status: 400 })
      if (body.mode === 'tailscale' && body.origin === null && body.port === 8443) {
        return Response.json({ ...tailscale, message: '端口已被占用' })
      }
    }
    return emptyTaskCatalog(url, init) ?? new Response(null, { status: 404 })
  })
  render(<App login={login} />)
  await clickMainTab(user, 'security')
  const mode = await screen.findByLabelText('远程访问模式')
  await user.selectOptions(mode, 'custom')
  await user.type(screen.getByLabelText('外部 HTTPS 来源'), 'https://proxy.example/path')
  const save = screen.getByRole('button', { name: '保存远程访问' })
  await user.click(save)
  expect(await screen.findByText('来源不应含路径')).toBeVisible()
  expect(screen.getByText('远程访问已关闭')).toBeVisible()
  await user.selectOptions(mode, 'tailscale')
  await user.click(save)
  expect(await screen.findByText('端口已被占用')).toBeVisible()
  expect(screen.queryByRole('button', { name: '生成远程登录链接' })).toBeNull()
  await user.click(screen.getByRole('button', { name: '重新检查入口' }))
  expect(await screen.findByRole('button', { name: '生成远程登录链接' })).toBeEnabled()
  expect(screen.queryByText('端口已被占用')).toBeNull()
})

it('allows a remote browser to issue an independent login link, but not to edit or refresh the entry', async () => {
  const user = userEvent.setup()
  const origin = 'https://proxy.example'
  const url = `${origin}/#login=another-browser`
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/security/remote') return Response.json({ ...remote, mode: 'custom', active: true, origin })
    if (path === '/api/security/credentials') return Response.json({ credentials: [current] })
    if (path === '/api/security/link' && JSON.parse(String(init.body)).remote) {
      return Response.json({ url, expiresAt: Math.floor(Date.now() / 1000) + 600 })
    }
    throw new Error(`Unexpected API ${path}`)
  })
  render(<SecurityPanel login={{ ...login, local: false }} />)
  const generate = await screen.findByRole('button', { name: '生成远程登录链接' })
  expect(screen.queryByLabelText('远程访问模式')).toBeNull()
  expect(screen.queryByRole('button', { name: '重新检查入口' })).toBeNull()
  await user.click(screen.getByRole('button', { name: /普通网址二维码/ }))
  expect(screen.getByRole('img', { name: '普通网址二维码' })).toBeVisible()
  expect(screen.queryByText(url)).toBeNull()
  await user.click(generate)
  expect(await screen.findByLabelText('一次性登录链接', { selector: 'code' })).toHaveTextContent(url)
  expect(screen.getByRole('img', { name: '一次性登录二维码' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: '关闭一次性登录链接' }))
  expect(screen.queryByText(url)).toBeNull()
  expect(screen.queryByRole('img', { name: '一次性登录二维码' })).toBeNull()
})

it('shows the API secret only at issuance and revokes an individual credential without signing out', async () => {
  const user = userEvent.setup()
  setToken('web_active')
  const credentials = [current, { ...current, id: 'other', label: '平板' }]
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/security/remote') return Response.json(remote)
    if (url === '/api/security/credentials') return Response.json({ credentials })
    if (url === '/api/security/tokens') {
      credentials.push({ ...current, id: 'script', kind: 'api', label: JSON.parse(String(init.body)).label })
      return Response.json({ token: 'api_one-time-display' })
    }
    if (url === '/api/security/credentials/script' && init.method === 'DELETE') return new Response(null, { status: 204 })
    throw new Error(`Unexpected API ${url}`)
  })
  render(<SecurityPanel login={login} />)
  await screen.findByText('当前登录')
  await user.type(screen.getByLabelText('Token 名称'), '  同步脚本  ')
  await user.click(screen.getByRole('button', { name: '签发 API Token' }))
  expect(await screen.findByText('api_one-time-display')).toBeVisible()
  await user.click(screen.getByRole('button', { name: '关闭主界面 API Token' }))
  await user.click(screen.getByRole('button', { name: '刷新登录与 Token' }))
  expect(screen.queryByText('api_one-time-display')).toBeNull()
  await user.click(screen.getByRole('button', { name: '撤销 同步脚本' }))
  await waitFor(() => expect(screen.queryByText('同步脚本')).toBeNull())
  expect(screen.getByText('平板')).toBeVisible()
  expect(getToken()).toBe('web_active')
})
