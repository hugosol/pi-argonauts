import { apiFetch, getToken, setToken } from './client'

export type BrowserLogin = { id: string; local: boolean; temporary: boolean; configOnly: boolean }
export type Credential = {
  id: string
  kind: 'browser' | 'api'
  label: string
  createdAt: number
  lastUsedAt: number
}
export type LoginLink = { url: string; expiresAt: number }
export type RemoteSettings = { mode: 'off' | 'tailscale' | 'custom'; port: number; origin: string | null }
export type RemoteStatus = RemoteSettings & { active: boolean; message: string }

export class SecurityError extends Error {}

async function send(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const response = await apiFetch(`/api/security/${path}`, {
    method, signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    if (path === 'exchange' && response.status === 401) throw new SecurityError('一次性登录链接无效、已使用或已过期。')
    const error = await response.json().catch(() => null)
    throw new SecurityError(error?.message || `请求失败（HTTP ${response.status}）。`)
  }
  return response
}

async function request<T>(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await send(path, method, body, signal)
  return response.json()
}

export async function exchange(token: string, signal: AbortSignal) {
  const agent = navigator.userAgent
  const browser = /Edg/.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox'
    : /Chrome|CriOS/.test(agent) ? 'Chrome' : /Safari/.test(agent) ? 'Safari' : '浏览器'
  const os = agent.match(/Windows|Android|iPhone|iPad|Macintosh|Linux/)?.[0]
  const label = os ? `${browser} · ${os}` : browser
  const value = await request<{ token: string; temporary: boolean }>('exchange', 'POST', { token, label }, signal)
  if (!value.token?.startsWith('web_') || typeof value.temporary !== 'boolean') throw new SecurityError('无法确认登录结果。')
  if (!signal.aborted) setToken(value.token, value.temporary)
}

export async function currentLogin(signal: AbortSignal) {
  const login = await request<BrowserLogin | null>('me', 'GET', undefined, signal)
  if (!login || typeof login.id !== 'string' || !login.id || typeof login.local !== 'boolean' ||
      typeof login.configOnly !== 'boolean' || typeof login.temporary !== 'boolean' ||
      (login.temporary && (!login.configOnly || !login.local))) throw new SecurityError('无法确认登录状态和启动模式。')
  return login
}

export async function logout(all = false) {
  const token = getToken()
  await send(all ? 'logout-all' : 'logout', 'POST')
  if (getToken() === token) {
    setToken(null)
    window.dispatchEvent(new Event('argo-unauthorized'))
  }
}

export const getCredentials = (signal?: AbortSignal) => request<{ credentials: Credential[] }>('credentials', 'GET', undefined, signal)
export async function revoke(id: string) {
  await send(`credentials/${encodeURIComponent(id)}`, 'DELETE')
}
export const issueLink = (remote: boolean) => request<LoginLink>('link', 'POST', { remote })
export const issueToken = (label: string) => request<{ token: string }>('tokens', 'POST', { label })
export const getRemote = (signal?: AbortSignal) => request<RemoteStatus>('remote', 'GET', undefined, signal)
export const saveRemote = (settings: RemoteSettings) => request<RemoteStatus>('remote', 'PUT', settings)
export const refreshRemote = () => request<RemoteStatus>('remote/refresh', 'POST', {})
