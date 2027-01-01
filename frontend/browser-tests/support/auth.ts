import type { APIRequestContext, Page } from '@playwright/test'
import { TOKEN_KEY } from '../../src/security/client'

type Login = { token: string; temporary: boolean }

// Helpers accepting absolute URLs may share a worker, never credentials across origins.
const logins = new Map<string, Login>()

export async function signIn(origin: string, token: string) {
  const response = await fetch(`${origin}/api/security/exchange`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, label: 'Playwright' }),
  })
  if (!response.ok) throw new Error(`Browser fixture login failed: HTTP ${response.status}`)
  const login: Login = await response.json()
  if (!login.token || typeof login.temporary !== 'boolean') throw new Error('Missing browser login')
  logins.set(origin, login)
}

export function forgetLogin(origin: string) {
  logins.delete(origin)
}

function loginFor(origin: string) {
  const login = logins.get(origin)
  if (!login) throw new Error('No browser login for this fixture origin')
  return login
}

// Seed only this navigation. Reloads and subsequent requests use the delivered client,
// including its normal handling of revoked credentials and configuration-only mode.
export async function openApp(page: Page, url: string) {
  const { origin } = new URL(url)
  const init = await page.addInitScript(({ origin, key, login }) => {
    if (location.origin !== origin || window !== window.top) return
    const storage = login.temporary ? sessionStorage : localStorage
    if (!login.temporary) sessionStorage.removeItem(key)
    storage.setItem(key, login.token)
  }, { origin, key: TOKEN_KEY, login: loginFor(origin) })
  try { return await page.goto(url) }
  finally { await init.dispose() }
}

function authorization(url: string, method = 'GET'): Record<string, string> {
  const { origin, pathname } = new URL(url)
  if (!pathname.startsWith('/api/')) throw new Error('Expected a main interface API URL')
  // Some scenario helpers post both launch operations and native Agent reports.
  if (method === 'POST' && pathname === '/api/sessions/events') return {}
  return { authorization: `Bearer ${loginFor(origin).token}` }
}

export function fetchApi(url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  const { authorization: bearer } = authorization(url, init?.method)
  if (bearer) headers.set('authorization', bearer)
  return fetch(url, { ...init, headers, redirect: 'error' })
}

export async function apiRequest(client: APIRequestContext, method: string, url: string, options?: Parameters<APIRequestContext['fetch']>[1]) {
  const headers = { ...options?.headers, ...authorization(url, method) }
  try {
    return await client.fetch(url, { ...options, method, headers, maxRedirects: 0 })
  } catch {
    // Playwright transport errors include the full outgoing Authorization header.
    throw new Error(`${method} ${new URL(url).pathname} failed before receiving an HTTP response`)
  }
}

export async function loginLink(origin: string): Promise<string> {
  const response = await fetchApi(`${origin}/api/security/link`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ remote: false }),
  })
  if (!response.ok) throw new Error(`Login link request failed: HTTP ${response.status}`)
  const { url } = await response.json()
  if (!url.startsWith(`${origin}/#login=`)) throw new Error('Unexpected login link origin')
  return url
}

/** A fault-injection relay has its own origin and must forward the client's real Bearer header. */
export async function signInRelay(upstream: string, relay: string) {
  const url = await loginLink(upstream)
  await signIn(relay, url.slice(url.indexOf('#login=') + 7))
}
