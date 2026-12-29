import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import App from '../../src/app/App'
import { createSseSessionFeed } from '../../src/sessions/sseSessionFeed'
import { FakeSessionEventSource } from '../support/fakeSessionEventSource'
import { clickMainTab } from '../support/navigation'
import { emptyTaskCatalog } from '../support/taskCatalog'

const pi = { agentId: 'group', harness: 'pi', sessionId: 'same', displayName: '甲', cwd: 'D:/work', online: true, state: 'working', roundSequence: 2, deliverable: true }
const omp = { ...pi, harness: 'omp', displayName: '乙', state: 'awaiting-input' }
const shutdown = { phase: 'none', serverTime: 1700000000000, monitoredAgentIds: [] }
const url = '/api/sessions/conversation'
const prompt = { id: 'question', role: 'user', text: '# 原文\n  继续', timestamp: '2026-01-03T00:00:00Z' }
const answer = { id: 'answer', role: 'assistant', text: '# 旧回答', timestamp: 1700000000000 }
const page = () => Response.json({ cwd: 'D:/work', messages: [prompt, answer], hasMore: false })

function mount(read: (query: URLSearchParams, signal: AbortSignal) => Response | Promise<Response>, reply?: () => Response | Promise<Response>) {
  const source = new FakeSessionEventSource('/api/sessions/events')
  const reads: string[] = []
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const catalog = emptyTaskCatalog(input, init)
    if (catalog) return catalog
    if (input.startsWith(url + '?')) {
      reads.push(input)
      return read(new URLSearchParams(input.slice(url.length + 1)), init!.signal!)
    }
    if (init?.method === 'POST' && input === url) {
      posts.push(JSON.parse(String(init.body)))
      return reply?.()
    }
    throw new Error(`Unexpected request ${input}`)
  })
  render(<StrictMode><App sessionFeed={createSseSessionFeed({ eventSourceFactory: () => source })} /></StrictMode>)
  act(() => source.emit('snapshot', { sessions: [pi, omp], shutdown }))
  clickMainTab(fireEvent, 'agent')
  const card = screen.getByText('甲').closest('article')!
  fireEvent.click(within(card).getByRole('button', { name: '对话' }))
  return { source, reads, posts }
}

const reader = () => within(screen.getByRole('dialog', { name: '原生会话阅读器' }))
const button = (name: string | RegExp) => reader().getByRole('button', { name })
const draft = () => reader().getByRole('textbox', { name: '回复' })
const change = (value: string) => fireEvent.change(draft(), { target: { value } })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reads just the selected Session, preserves repeated input and replaces the entire paged branch', async () => {
  const before = window.location.href
  const older = { ...prompt, id: 'prior', timestamp: null }
  const responses = [
    Response.json({ cwd: 'D:/work', messages: [prompt, answer], hasMore: true }),
    Response.json({ cwd: 'D:/work', messages: [older, prompt, answer], hasMore: false }),
    Response.json({ cwd: 'D:/work', messages: [older, prompt, { id: 'new', role: 'assistant', text: '# 新回答' }], hasMore: false }),
  ]
  const { reads } = mount(() => responses.shift()!)
  expect(await reader().findByRole('heading', { name: '旧回答' })).toBeVisible()
  const input = reader().getByRole('article', { name: '用户' })
  expect(input.querySelector('p')!.textContent).toBe(prompt.text)
  expect(input.querySelector('time')).toHaveAttribute('datetime', '2026-01-03T00:00:00.000Z')
  expect(reader().getByRole('article', { name: '助手' }).querySelector('time')).toHaveAttribute('datetime', '2023-11-14T22:13:20.000Z')
  const list = reader().getByRole('navigation', { name: '当前会话' })
  expect(within(list).getAllByRole('button').map(b => b.textContent)).toMatchObject([expect.stringContaining('乙'), expect.stringContaining('甲')])
  fireEvent.click(button('收起侧栏'))
  expect(reader().queryByRole('navigation')).toBeNull()
  fireEvent.click(button('展开侧栏'))
  await act(async () => { fireEvent.click(button('加载更早消息')) })
  expect(reader().getAllByRole('article', { name: '用户' })[0].querySelector('time')).toBeNull()
  expect(reader().queryByRole('button', { name: '加载更早消息' })).toBeNull()
  fireEvent.click(button('刷新'))
  expect(await reader().findByRole('heading', { name: '新回答' })).toBeVisible()
  expect(reader().queryByText('旧回答')).toBeNull()
  expect(reader().getAllByRole('article').map(row => row.getAttribute('aria-label'))).toEqual(['用户', '用户', '助手'])
  expect(reads).toEqual([`${url}?harness=pi&sessionId=same&limit=40`, `${url}?harness=pi&sessionId=same&limit=80&from=question`, `${url}?harness=pi&sessionId=same&limit=80&from=prior`])
  expect(window.location.href).toBe(before)
  fireEvent.click(button('返回'))
  expect(screen.getByRole('heading', { name: '当前会话' })).toBeVisible()
})

it('keeps repeated user pictures in place and resolves the reply again when the runtime directory changes', async () => {
  const blob = 'C:\\agent\\blobs\\' + 'a'.repeat(64)
  const question = { ...prompt, images: [{ offset: 0, src: blob }, { offset: 0, src: blob }] }
  let cwd = pi.cwd
  const { source } = mount(() => Response.json({ cwd, messages: [question, { ...answer, text: '![截图](image.png)' }], hasMore: false }))
  const picture = await reader().findByRole<HTMLImageElement>('img', { name: '截图' })
  const rows = reader().getAllByRole('article')
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['用户', '助手'])
  const images = within(rows[0]).getAllByRole<HTMLImageElement>('img')
  expect(images.map(img => new URL(img.src).searchParams.get('src'))).toEqual([blob, blob])
  expect(new URL(picture.src).searchParams.get('cwd')).toBe('D:/work')
  cwd = 'D:/resumed'
  await act(async () => source.emit('upsert', { session: { ...pi, cwd } }))
  const next = reader().getByRole<HTMLImageElement>('img', { name: '截图' })
  expect(new URL(next.src).searchParams.get('cwd')).toBe('D:/resumed')
})

it('rejects network URLs in native image blocks without opening a network resource', async () => {
  mount(() => Response.json({ cwd: 'D:/work', messages: [{ ...prompt, images: [{ offset: 0, src: 'https://example.org/private' }] }], hasMore: false }))
  expect(await reader().findByRole('alert')).toBeVisible()
  expect(reader().queryByRole('article')).toBeNull()
  change('仍不可投递')
  expect(button('发送')).toBeDisabled()
})

it('copies a multiline code block without the Clipboard API while the page outside the reader is inert', async () => {
  const code = 'if (a < b) {\n  print("&");\n}'
  mount(() => Response.json({ cwd: 'D:/work', messages: [{ ...answer, text: '```js\n' + code + '\n```' }], hasMore: false }))
  const copy = await reader().findByRole('button', { name: '复制代码' })
  const original = Object.getOwnPropertyDescriptor(document, 'execCommand')
  let clipboard = ''
  Object.defineProperty(document, 'execCommand', { configurable: true, value: (command: string) => {
    const selection = document.activeElement
    if (command !== 'copy' || !(selection instanceof HTMLTextAreaElement) || !selection.closest('dialog[open]')) return false
    clipboard = selection.value.slice(selection.selectionStart, selection.selectionEnd)
    return true
  } })
  try {
    copy.focus()
    await act(async () => { fireEvent.click(copy) })
    expect(clipboard).toBe(code)
    expect(copy).toHaveFocus()
    expect(reader().getByText('已复制')).toBeVisible()
  } finally {
    if (original) Object.defineProperty(document, 'execCommand', original)
    else Reflect.deleteProperty(document, 'execCommand')
  }
})

it('coalesces selected round changes and checks once more after completion, then only on recovery and visibility', async () => {
  const { source, reads } = mount(page)
  await reader().findByText('旧回答')
  vi.useFakeTimers()
  const upsert = async (session: typeof pi) => act(async () => source.emit('upsert', { session }))
  await upsert({ ...omp, roundSequence: 5 })
  await upsert({ ...pi, displayName: '新名称' })
  expect(reads).toHaveLength(1)
  await upsert({ ...pi, roundSequence: 3 })
  expect(reads).toHaveLength(2)
  const done = { ...pi, roundSequence: 4, state: 'awaiting-input' }
  await upsert(done)
  expect(reads).toHaveLength(3)
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(reads).toHaveLength(4)
  await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
  expect(reads).toHaveLength(4)
  await upsert({ ...done, state: 'working' })
  expect(reads).toHaveLength(5)
  change('保留')
  act(() => source.fail())
  expect(button('发送')).toBeDisabled()
  act(() => source.open())
  expect(reads).toHaveLength(5)
  await act(async () => source.emit('snapshot', { sessions: [{ ...done, state: 'working' }, omp], shutdown }))
  expect(button('发送')).toBeEnabled()
  expect(reads).toHaveLength(6)
  await act(async () => { fireEvent(document, new Event('visibilitychange')) })
  expect(reads).toHaveLength(7)
  await upsert({ ...pi, online: false })
  expect(reads).toHaveLength(8)
  expect(button('发送')).toBeDisabled()
  await act(async () => source.emit('remove', pi))
  expect(reads).toHaveLength(9)
  expect(reader().getByText('旧回答')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  await upsert({ ...pi, deliverable: false })
  expect(button('发送')).toBeDisabled()
  await upsert(pi)
  expect(button('发送')).toBeEnabled()
  expect(draft()).toHaveValue('保留')
  expect(reads.every(value => value.includes('harness=pi&sessionId=same'))).toBe(true)
})

it('cancels old reads and keeps drafts and delayed receipts with their own Session through drawer switches', async () => {
  vi.stubGlobal('matchMedia', (query: string) => Object.assign(new EventTarget(), { matches: query.includes('max-width') }))
  const pending = Promise.withResolvers<Response>()
  const slow = Promise.withResolvers<Response>()
  let old: AbortSignal | undefined
  const { posts } = mount((query, signal) => {
    if (query.get('harness') === 'omp') return Response.json({ cwd: 'D:/work', messages: [{ ...answer, text: '乙的对话' }], hasMore: false })
    if (query.has('from') && !old) { old = signal; return slow.promise }
    return page()
  }, () => pending.promise)
  await reader().findByText('旧回答')
  const submitted = '  保留空格\n第二行  '
  change(submitted)
  for (const init of [{}, { ctrlKey: true }, { isComposing: true }]) fireEvent.keyDown(draft(), { key: 'Enter', ...init })
  expect(posts).toEqual([])
  fireEvent.click(button('发送'))
  expect(posts).toEqual([{ harness: 'pi', sessionId: 'same', text: submitted }])
  expect(button('发送')).toBeDisabled()
  change('下一条')
  fireEvent.click(button('刷新'))
  fireEvent.click(button('切换会话'))
  fireEvent.click(button(/乙/))
  await reader().findByText('乙的对话')
  expect(old?.aborted).toBe(true)
  expect(reader().queryByRole('navigation')).toBeNull()
  expect(draft()).toHaveValue('')
  change('乙的草稿')
  await act(async () => { pending.resolve(Response.json({ status: 'submitted' })); slow.resolve(page()) })
  expect(reader().queryByText('旧回答')).toBeNull()
  expect(reader().queryByText(/已提交/)).toBeNull()
  expect(draft()).toHaveValue('乙的草稿')
  fireEvent.click(button('切换会话'))
  fireEvent.click(button(/甲/))
  expect(await reader().findByText('旧回答')).toBeVisible()
  expect(draft()).toHaveValue('下一条')
  expect(reader().getByText(/已提交/)).toBeVisible()
  expect(reader().getAllByRole('article')).toHaveLength(2)
  fireEvent.click(button('切换会话'))
  fireEvent.click(button('关闭会话列表'))
  expect(draft()).toHaveValue('下一条')
})

it('does not replace verified text with a superseded failure or refresh a Session after leaving it', async () => {
  const stale = Promise.withResolvers<Response>()
  let hold = false
  const { source, reads } = mount(() => hold ? stale.promise : page())
  await reader().findByText('旧回答')
  change('当前草稿')
  vi.useFakeTimers()
  hold = true
  fireEvent.click(button('刷新'))
  hold = false
  await act(async () => source.emit('upsert', { session: { ...pi, state: 'awaiting-input' } }))
  await act(async () => { stale.resolve(Response.json({ code: 'identity', message: '原生身份冲突。' }, { status: 409 })) })
  expect(reader().queryByRole('alert')).toBeNull()
  expect(button('发送')).toBeEnabled()
  fireEvent.click(button('返回'))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(reads).toHaveLength(3)
})

it('distinguishes empty history from failed verification and revokes sending after a later failure', async () => {
  const error = (message: string) => Response.json({ code: 'branch', message }, { status: 409 })
  const responses = [error('原生会话尚未落盘。'), Response.json({ cwd: 'D:/work', messages: [], hasMore: false }), error('原生会话父链断裂。'), Response.json({ cwd: 'D:/work', messages: [{ role: 'tool' }], hasMore: false }), page()]
  mount(() => responses.shift()!)
  expect(await reader().findByText('原生会话尚未落盘。')).toBeVisible()
  expect(button('发送')).toBeDisabled()
  fireEvent.click(button('刷新'))
  expect(await reader().findByText(/暂无对话消息/)).toBeVisible()
  change('保留')
  expect(button('发送')).toBeEnabled()
  fireEvent.click(button('刷新'))
  expect(await reader().findByText('原生会话父链断裂。')).toBeVisible()
  expect(reader().queryByText(/暂无对话消息/)).toBeNull()
  expect(button('发送')).toBeDisabled()
  await act(async () => { fireEvent.click(button('刷新')) })
  expect(button('发送')).toBeDisabled()
  expect(reader().getByRole('alert')).toBeVisible()
  fireEvent.click(button('刷新'))
  await reader().findByText('旧回答')
  expect(draft()).toHaveValue('保留')
  expect(button('发送')).toBeEnabled()
})

it('clears only confirmed submissions, never inserts a reply or retries on an ambiguous receipt', async () => {
  const results = [Response.json({ status: 'rejected' }), Response.json({ status: 'unavailable' }, { status: 409 }), Response.json({ status: 'unknown' }), Response.json({ accepted: true }), Response.json({ status: 'submitted' }, { status: 503 }), Response.error(), Response.json({ status: 'submitted' })]
  const { posts } = mount(page, () => results.shift()!)
  await reader().findByText('旧回答')
  change('确认前\n保留')
  for (const expected of [/未提交/, /未提交/, /先核对对话/, /先核对对话/, /先核对对话/, /先核对对话/]) {
    await act(async () => { fireEvent.click(button('发送')) })
    expect(reader().getByText(expected)).toBeVisible()
    expect(draft()).toHaveValue('确认前\n保留')
    await act(async () => { fireEvent.click(button('刷新')) })
  }
  expect(posts).toHaveLength(6)
  fireEvent.click(button('发送'))
  expect(await reader().findByText(/已提交/)).toBeVisible()
  expect(draft()).toHaveValue('')
  expect(reader().getAllByRole('article')).toHaveLength(2)
  expect(posts).toHaveLength(7)
})
