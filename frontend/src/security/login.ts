import { startStartup, type StartupProgress } from '../app/startup'
import { currentLogin, exchange, SecurityError, type BrowserLogin } from './api'
import { getToken, TOKEN_KEY } from './client'

export type LoginState = StartupProgress | { kind: 'out'; message?: string } | { kind: 'ready'; login: BrowserLogin }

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
  let cancel: (() => void) | undefined
  let observedToken: string | null = null

  function showError(error: unknown) {
    cancel?.()
    const message = error instanceof SecurityError
      ? error.message : '无法确认登录状态。请检查服务连接后刷新页面。'
    render({ kind: 'out', message })
  }

  async function check(link: string | null) {
    cancel?.()
    cancel = undefined
    let controller: AbortController | undefined
    try {
      observedToken = getToken()
      if (link === null && !observedToken) return render({ kind: 'out' })
      if (link !== null) {
        if (!link) throw new SecurityError('一次性登录链接不完整。')
        controller = new AbortController()
        cancel = controller.abort.bind(controller)
        render({ kind: 'checking' })
        await exchange(link, controller.signal)
        if (controller.signal.aborted) return
        observedToken = getToken()
      }
    } catch (error) {
      if (!controller?.signal.aborted) showError(error)
      return
    }

    cancel = startStartup(async ({ signal, ready, fail }) => {
      let login: BrowserLogin
      try {
        login = await currentLogin(signal)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof TypeError) return fail()
        return showError(error)
      }
      if (signal.aborted) return
      ready()
      if (observedToken === getToken()) render({ kind: 'ready', login })
    }, render)
  }

  function unauthorized() {
    cancel?.()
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
    cancel?.()
    window.removeEventListener('argo-unauthorized', unauthorized)
    window.removeEventListener('storage', storage)
    window.removeEventListener('hashchange', navigate)
    window.removeEventListener('pageshow', restore)
  }
}
