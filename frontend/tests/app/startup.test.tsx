import { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AuthenticatedApp from '../../src/app/AuthenticatedApp'
import { emptyTaskCatalog } from '../support/taskCatalog'

const login = { id: 'current', local: true, temporary: false, configOnly: false }
const viewer = { epoch: 'shared', revision: 1, entries: [
  { id: 'one', harness: 'pi', sessionId: 'saved', displayName: '离线会话', text: '', draftVersion: 0, annotations: [] },
] }
const snapshot = { sessions: [], shutdown: { phase: 'none', serverTime: 0, monitoredAgentIds: [] }, viewer }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ReadableStream', NodeReadableStream)
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function stream() {
  let controller: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    emit(name: string, data: unknown) {
      controller.enqueue(new TextEncoder().encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`))
    },
    close() { controller.close() },
  }
}

function open(connect: () => Response) {
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/sessions/events') {
      signals.push(init.signal!)
      return connect()
    }
    if (url.startsWith('/api/sessions/conversation?')) return Response.json({ cwd: 'D:/work', messages: [], hasMore: false })
    return emptyTaskCatalog(url, init) ?? new Response(null, { status: 404 })
  })
  render(<AuthenticatedApp login={login} />)
  return signals
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

it('waits for a full viewer snapshot, not an open stream, a partial snapshot or a delta', async () => {
  const first = stream()
  const second = stream()
  const signals = open(vi.fn().mockReturnValueOnce(first.response).mockReturnValueOnce(second.response))
  first.emit('snapshot', { ...snapshot, viewer: undefined })
  first.emit('viewer', viewer)
  await advance(4999)
  expect(screen.getByRole('status')).toHaveTextContent('正在获取会话列表')
  expect(screen.queryByRole('tabpanel')).toBeNull()
  expect(signals[0].aborted).toBe(false)
  await advance(1)
  expect(signals[0].aborted).toBe(true)
  expect(screen.getByRole('status')).toHaveTextContent('1/5')
  await advance(1999)
  expect(signals).toHaveLength(1)
  await advance(1)
  second.emit('snapshot', snapshot)
  await advance(0)
  expect(screen.getByRole('tabpanel', { name: 'viewer' })).toBeVisible()
  await advance(6000)
  expect(signals).toHaveLength(2)
  expect(signals[1].aborted).toBe(false)
  second.emit('viewer', { ...viewer, entries: [], revision: 2 })
  await advance(0)
  expect(screen.getByTestId('panel-agent')).toBeVisible()
})

it('stops after five retries, resets on click, and keeps automatic reconnection after landing', async () => {
  const live = stream()
  const restored = stream()
  let online: Response | undefined
  const signals = open(() => {
    if (!online) throw new TypeError('offline')
    return online
  })
  await advance(12000)
  expect(signals).toHaveLength(6)
  expect(screen.getByRole('alert')).toHaveTextContent('无法连接服务端')
  expect(screen.queryByRole('tabpanel')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重新连接' }))
  await advance(0)
  expect(signals).toHaveLength(7)
  expect(screen.getByRole('status')).toHaveTextContent('1/5')
  online = live.response
  live.emit('snapshot', { ...snapshot, viewer: { ...viewer, revision: 0, entries: [] } })
  await advance(2000)
  expect(screen.getByRole('tabpanel', { name: 'task' })).toBeVisible()
  online = undefined
  live.close()
  await advance(12000)
  online = restored.response
  restored.emit('snapshot', snapshot)
  await advance(2000)
  expect(screen.getByRole('tab', { name: 'viewer' })).toBeVisible()
  expect(screen.getByRole('tabpanel', { name: 'task' })).toBeVisible()
})

it.each([['/#agent/history/alpha', 'agent'], ['/?readerDock=work&readerFile=index.html', 'dock']])(
  'opens %s without waiting for session data', async (url, tab) => {
    window.history.replaceState(null, '', url)
    let publishSnapshot: (() => void) | undefined
    open(() => {
      const source = stream()
      publishSnapshot = () => source.emit('snapshot', snapshot)
      return source.response
    })
    expect(screen.getByRole('tabpanel', { name: tab })).toBeVisible()
    publishSnapshot?.()
    await advance(0)
    expect(screen.getByRole('tab', { name: 'viewer' })).toBeVisible()
    expect(screen.getByRole('tabpanel', { name: tab })).toBeVisible()
  },
)
