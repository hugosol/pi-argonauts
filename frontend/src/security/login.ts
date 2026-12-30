import { currentLogin, exchange, SecurityError, type BrowserLogin } from './api'
import { getToken, TOKEN_KEY } from './client'

export type LoginState = { kind: 'checking' } | { kind: 'out'; message?: string } | { kind: 'ready'; login: BrowserLogin }

function takeLoginFragment() {
  const { hash } = window.location
  if (!hash.startsWith('#login=')) return null
  const url = new URL(window.location.href)
  url.hash = ''
  window.history.replaceState(window.history.state, '', url)
  return new URLSearchParams(hash.slice(1)).get('login')
}

// Start before rendering React: a StrictMode remount must not spend a link twice.
export function observeLogin(render: (state: LoginState) => void) {
  let pending: AbortController | undefined
  let observedToken: string | null = null

  async function check(link: string | null) {
    pending?.abort()
    pending = new AbortController()
    const { signal } = pending
    try {
      observedToken = getToken()
      if (link === null && !observedToken) return render({ kind: 'out' })
      render({ kind: 'checking' })
      if (link !== null) {
        if (!link) throw new SecurityError('一次性登录链接不完整。')
        await exchange(link, signal)
        if (signal.aborted) return
        observedToken = getToken()
      }
      const login = await currentLogin(signal)
      if (!signal.aborted && observedToken === getToken()) render({ kind: 'ready', login })
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof SecurityError
        ? error.message : '无法确认登录状态。请检查服务连接后刷新页面。'
      render({ kind: 'out', message })
    }
  }

  function unauthorized() {
    pending?.abort()
    observedToken = null
    render({ kind: 'out', message: '当前登录已退出或失效。' })
  }
  function storage(event: StorageEvent) {
    if ((event.key === TOKEN_KEY || event.key === null) && observedToken !== getToken()) void check(null)
  }
  function navigate() {
    const link = takeLoginFragment()
    if (link !== null) void check(link)
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted) void check(takeLoginFragment())
  }

  window.addEventListener('argo-unauthorized', unauthorized)
  window.addEventListener('storage', storage)
  window.addEventListener('hashchange', navigate)
  window.addEventListener('pageshow', restore)
  void check(takeLoginFragment())
  return () => {
    pending?.abort()
    window.removeEventListener('argo-unauthorized', unauthorized)
    window.removeEventListener('storage', storage)
    window.removeEventListener('hashchange', navigate)
    window.removeEventListener('pageshow', restore)
  }
}
