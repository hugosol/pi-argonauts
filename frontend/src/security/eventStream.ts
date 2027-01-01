import { createParser } from 'eventsource-parser'
import { apiFetch } from './client'

type Listener = (event: { data: string }) => void

export type EventStream = {
  addEventListener(type: string, listener: Listener): void
  close(): void
}

/** Each feed starts with a complete snapshot or reloads on open. No event replay is needed. */
export function openEventStream(url: string): EventStream {
  const listeners = new Map<string, Set<Listener>>()
  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let retry = 2000

  function dispatch(type: string, data = '') {
    if (signal.aborted) return
    listeners.get(type)?.forEach(listener => listener({ data }))
  }

  async function connect() {
    let terminal = false
    try {
      const response = await apiFetch(url, { signal, headers: { Accept: 'text/event-stream' } })
      terminal = response.status === 401 || response.status === 403 || response.status === 204
      if (response.status !== 200 || !response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
        await response.body?.cancel()
      } else {
        const parser = createParser({
          onEvent: event => dispatch(event.event || 'message', event.data),
          onRetry: ms => { retry = ms },
        })
        dispatch('open')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        try {
          while (!signal.aborted) {
            const chunk = await reader.read()
            if (chunk.done) break
            parser.feed(decoder.decode(chunk.value, { stream: true }))
          }
        } finally {
          await reader.cancel()
        }
      }
    } catch {
      // A transport failure and a clean EOF both interrupt a live observation.
    }
    if (signal.aborted) return
    dispatch('error')
    if (!terminal && !signal.aborted) timer = window.setTimeout(connect, retry)
  }

  void connect()
  return {
    addEventListener(type: string, listener: Listener) {
      const handlers = listeners.get(type) ?? new Set<Listener>()
      handlers.add(listener)
      listeners.set(type, handlers)
    },
    close() {
      clearTimeout(timer)
      controller.abort()
      listeners.clear()
    },
  }
}
