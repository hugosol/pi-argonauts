export const TOKEN_KEY = 'argo-browser-login'

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string | null, temporary = false): void {
  if (token && temporary) {
    sessionStorage.setItem(TOKEN_KEY, token)
    return
  }
  if (token) {
    localStorage.setItem(TOKEN_KEY, token)
    sessionStorage.removeItem(TOKEN_KEY)
  } else if (sessionStorage.getItem(TOKEN_KEY) !== null) {
    sessionStorage.removeItem(TOKEN_KEY)
  } else {
    localStorage.removeItem(TOKEN_KEY)
  }
}

/** Only the main interface API receives a browser login, never a redirect or an external resource. */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : undefined
  const url = new URL(request?.url ?? String(input), document.baseURI)
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) {
    throw new TypeError('仅允许访问当前实例的 API。')
  }
  const token = url.pathname === '/api/security/exchange' ? null : getToken()
  const headers = new Headers(init?.headers ?? request?.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  else headers.delete('Authorization')
  const response = await fetch(input, {
    ...init, headers, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
    // The page's no-referrer policy can turn POST Origin into null. Send only the origin, never the page URL.
    referrerPolicy: 'same-origin', referrer: `${location.origin}/`,
  })
  // An old request can finish after an exchange in this or another tab.
  if (response.status === 401 && !init?.signal?.aborted && token && token === getToken()) {
    setToken(null)
    window.dispatchEvent(new Event('argo-unauthorized'))
  }
  return response
}
