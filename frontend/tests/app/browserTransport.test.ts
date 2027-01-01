import { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch, getToken, setToken, TOKEN_KEY } from '../../src/security/client'
import { openEventStream } from '../../src/security/eventStream'
import { mediaUrl } from '../../src/security/media'

afterEach(() => {
  sessionStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_KEY)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('limits credentials and exchange secrets to the same-origin API, keeping Request headers intact', async () => {
  setToken('web_current')
  const send = vi.fn(async (_input: RequestInfo | URL, _init: RequestInit) => new Response())
  vi.stubGlobal('fetch', send)
  for (const path of ['//other.example/api/config', '/api/../assets/app.js', '/\\other.example/api/me', `${location.protocol}//${location.hostname}:42010/api/security/exchange`]) {
    await expect(apiFetch(path)).rejects.toThrow()
  }
  expect(send).not.toHaveBeenCalled()
  const request = new Request(location.origin + '/api/docks', { headers: { 'Content-Type': 'application/json' } })
  await apiFetch(request)
  const [, init] = send.mock.calls[0]
  expect(init).toMatchObject({ credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-store' })
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer web_current')
  expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
  expect(request.headers.has('Authorization')).toBe(false)
})

it('does not log out a newer login on a late 401 or a refused link exchange', async () => {
  const pending = Promise.withResolvers<Response>()
  const send = vi.fn((_url: RequestInfo | URL, _init: RequestInit) => pending.promise)
  vi.stubGlobal('fetch', send)
  const revoked = vi.fn()
  window.addEventListener('argo-unauthorized', revoked)
  try {
    setToken('web_old')
    const stale = apiFetch('/api/docks')
    setToken('web_new')
    pending.resolve(new Response(null, { status: 401 }))
    await stale
    await apiFetch('/api/security/exchange', { method: 'POST', referrerPolicy: 'no-referrer' })
    const exchange = send.mock.calls[1][1]
    expect(exchange).toMatchObject({ referrerPolicy: 'same-origin', referrer: `${location.origin}/` })
    expect(new Headers(exchange.headers).has('Authorization')).toBe(false)
    expect(revoked).not.toHaveBeenCalled()
    expect(getToken()).toBe('web_new')
    await Promise.all([apiFetch('/api/docks'), apiFetch('/api/tasks')])
    expect(getToken()).toBeNull()
    expect(revoked).toHaveBeenCalledTimes(1)
  } finally {
    window.removeEventListener('argo-unauthorized', revoked)
  }
})

it('returns to the persistent login after a run-only credential expires without retrying the refused request', async () => {
  setToken('web_temporary', true)
  expect(getToken()).toBe('web_temporary')
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
  setToken('web_permanent')
  expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull()
  expect(localStorage.getItem(TOKEN_KEY)).toBe('web_permanent')
  setToken('web_temporary', true)
  expect(getToken()).toBe('web_temporary')
  const send = vi.fn(async (_url: RequestInfo | URL, _init: RequestInit) => new Response())
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', send)
  await apiFetch('/api/security/me')
  expect(send).toHaveBeenCalledTimes(1)
  expect(getToken()).toBe('web_permanent')
  await apiFetch('/api/security/me')
  expect(send.mock.calls.map(([, init]) => new Headers(init.headers).get('Authorization')))
    .toEqual(['Bearer web_temporary', 'Bearer web_permanent'])
})

it('reassembles named and unnamed SSE frames, reconnects on EOF, and stops on revocation', async () => {
  vi.stubGlobal('ReadableStream', NodeReadableStream)
  vi.useFakeTimers()
  setToken('web_stream')
  const payload = new TextEncoder().encode(': ping\r\nretry: 75\r\nevent: snapshot\r\ndata: 甲\r\ndata: 乙\r\n\r\ndata: changed\n\n')
  const body = new ReadableStream<Uint8Array>({ start(stream) {
    for (const byte of payload) stream.enqueue(Uint8Array.of(byte))
    stream.close()
  } })
  const send = vi.fn(async (_url: RequestInfo | URL, _init: RequestInit) => new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }))
  vi.stubGlobal('fetch', send)
  const stream = openEventStream('/api/sessions/events')
  const seen: string[] = []
  for (const name of ['open', 'snapshot', 'message', 'error']) stream.addEventListener(name, event => seen.push(name + ':' + event.data))
  try {
    await vi.advanceTimersByTimeAsync(74)
    expect(seen).toEqual(['open:', 'snapshot:甲\n乙', 'message:changed', 'error:'])
    expect(send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(getToken()).toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    expect(send).toHaveBeenCalledTimes(2)
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe('/api/sessions/events')
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer web_stream')
    }
  } finally {
    stream.close()
  }
})

it('cancels an outstanding connection and suppresses late frames on unsubscribe', async () => {
  const pending = Promise.withResolvers<Response>()
  const send = vi.fn((_url: RequestInfo | URL, _init: RequestInit) => pending.promise)
  vi.stubGlobal('fetch', send)
  const stream = openEventStream('/api/docks/watch')
  const notify = vi.fn()
  stream.addEventListener('open', notify)
  stream.addEventListener('snapshot', notify)
  stream.close()
  expect(send.mock.calls[0][1].signal?.aborted).toBe(true)
  pending.resolve(new Response('event: snapshot\ndata: old\n\n', { headers: { 'Content-Type': 'text/event-stream' } }))
  await pending.promise
  expect(notify).not.toHaveBeenCalled()
})

it('keeps SVG downloads opaque rather than exposing a same-origin executable blob', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script></svg>'
  vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob([svg], { type: 'image/svg+xml' }) }))
  const src = await mediaUrl('/api/conversation-images?src=one.svg', new AbortController().signal)
  expect(src).toBe('data:image/svg+xml;base64,' + btoa(svg))
})
