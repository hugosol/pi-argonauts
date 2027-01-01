import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReaderContext } from '../../src/sessions/ReaderContext'
import type { SessionView } from '../../src/sessions/sessionFeed'

const pi = { harness: 'pi', sessionId: 'shared', displayName: '甲' } as const
const omp = { ...pi, harness: 'omp', displayName: '乙' } as const
const idle: SessionView = { ...pi, agentId: 'agent', cwd: 'D:/work', online: true, state: 'idle', compactModes: ['default'] }
const usage = { tokens: 1234, contextWindow: 200_000, budget: 100_000, provider: 'test-provider' }
const desktop = { target: pi, selected: idle, connected: true, mobile: false, usage }
const touch = { ...desktop, mobile: true, target: omp,
  selected: { ...idle, ...omp, state: 'awaiting-input' as const, compactModes: ['soft', 'snapcompact'] } }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const dialog = () => within(screen.getByRole('dialog', { name: '压缩上下文' }))
const mode = (name: string) => dialog().getByRole('radio', { name })

function openMobile() {
  click(/^上下文/)
  const details = screen.getByRole('dialog', { name: '上下文详情' })
  fireEvent.click(within(details).getByRole('button', { name: 'compact' }))
}

function transport() {
  const post = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
  vi.stubGlobal('fetch', post)
  return post
}

afterEach(() => { vi.unstubAllGlobals() })

it('confirms Pi default with exact context usage and no mode picker, then closes before the receipt', async () => {
  const post = transport()
  const pending = Promise.withResolvers<Response>()
  post.mockReturnValue(pending.promise)
  render(<ReaderContext {...desktop} />)
  click('compact')
  expect(dialog().getByText('1,234 / 100,000')).toBeVisible()
  expect(dialog().getByText('200,000')).toBeVisible()
  expect(dialog().getByText('test-provider')).toBeVisible()
  expect(dialog().getByText(/完整对话/)).toBeVisible()
  expect(dialog().queryByRole('radio')).toBeNull()
  click('取消')
  expect(post).not.toHaveBeenCalled()
  click('compact')
  click('确认压缩')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button('compact')).toBeDisabled()
  expect(post).toHaveBeenCalledTimes(1)
  const [url, init] = post.mock.calls[0]
  expect(url).toBe('/api/sessions/compact')
  expect(init.method).toBe('POST')
  expect(JSON.parse(String(init.body))).toEqual({ harness: 'pi', sessionId: 'shared', mode: 'default' })
  await act(async () => pending.resolve(Response.json({ status: 'submitted' })))
  expect(screen.getByRole('status')).toHaveTextContent('已发起压缩')
  expect(screen.queryByText(/压缩成功|压缩完成/)).toBeNull()
  expect(button('compact')).toBeEnabled()
})

it('opens Pi confirmation from the mobile meter without leaving focus on the newly activated submit button', async () => {
  const post = transport().mockResolvedValue(Response.json({ status: 'submitted' }))
  render(<ReaderContext {...desktop} mobile />)
  const meter = button(/^上下文/)
  act(() => meter.focus())
  fireEvent.click(meter)
  const trigger = button('compact')
  act(() => trigger.focus())
  fireEvent.click(trigger)
  expect(button('确认压缩')).not.toHaveFocus()
  expect(dialog().queryByRole('radio')).toBeNull()
  expect(post).not.toHaveBeenCalled()
  click('确认压缩')
  expect(await screen.findByRole('status')).toHaveTextContent('已发起压缩')
  expect(JSON.parse(String(post.mock.calls[0][1].body))).toEqual({ harness: 'pi', sessionId: 'shared', mode: 'default' })
})

it('offers both OMP modes from mobile details, resets to SnapCompact, and never falls back after SnapCompact rejection', async () => {
  const post = transport().mockResolvedValue(Response.json({ status: 'rejected', reason: '模型未启用视觉输入' }))
  render(<ReaderContext {...touch} />)
  expect(screen.queryByRole('button', { name: 'compact' })).toBeNull()
  openMobile()
  expect(dialog().getByText('1,234 / 100,000')).toBeVisible()
  expect(dialog().getByText(/文字摘要.*费用/)).toBeVisible()
  expect(dialog().getByText(/归档.*图片/)).toBeVisible()
  expect(dialog().getByText(/完整对话/)).toBeVisible()
  expect(mode('SnapCompact')).toBeChecked()
  fireEvent.click(mode('Soft'))
  click('取消')
  expect(post).not.toHaveBeenCalled()
  openMobile()
  expect(mode('SnapCompact')).toBeChecked()
  click('确认压缩')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await screen.findByRole('alert')).toHaveTextContent(/拒绝.*模型未启用视觉输入/)
  expect(post).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(post.mock.calls[0][1].body))).toEqual({ harness: 'omp', sessionId: 'shared', mode: 'snapcompact' })
})

it.each([
  ['unavailable', /不可用/], ['unknown', /无法确认/], ['lost', /无法确认/], ['malformed', /无法确认/],
] as const)('distinguishes %s from refusal without retrying the Soft request', async (status, message) => {
  const post = transport()
  if (status === 'lost') post.mockRejectedValue(new TypeError('network'))
  else post.mockResolvedValue(Response.json({ status }))
  render(<ReaderContext {...touch} mobile={false} usage={undefined} />)
  click('compact')
  fireEvent.click(mode('Soft'))
  click('确认压缩')
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(post).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(post.mock.calls[0][1].body))).toEqual({ harness: 'omp', sessionId: 'shared', mode: 'soft' })
})

it('gates on required modes and checks the latest live work and compact facts while confirming', () => {
  const post = transport()
  const { rerender } = render(<ReaderContext {...desktop} selected={undefined} />)
  for (const compactModes of [undefined, [], ['soft'], ['snapcompact'], ['default']]) {
    rerender(<ReaderContext {...touch} mobile={false} selected={{ ...touch.selected, compactModes }} />)
    expect(screen.queryByRole('button', { name: 'compact' })).toBeNull()
  }
  rerender(<ReaderContext {...desktop} selected={{ ...idle, compactModes: ['soft'] }} />)
  expect(screen.queryByRole('button', { name: 'compact' })).toBeNull()
  rerender(<ReaderContext {...desktop} />)
  click('compact')
  for (const change of [{ online: false }, { state: 'working' }, { state: undefined }, { compactStatus: 'compacting' }, { compactModes: [] }] satisfies Partial<SessionView>[]) {
    rerender(<ReaderContext {...desktop} selected={{ ...idle, ...change }} />)
    expect(button('确认压缩')).toBeDisabled()
    click('确认压缩')
  }
  rerender(<ReaderContext {...desktop} connected={false} />)
  expect(button('确认压缩')).toBeDisabled()
  expect(post).not.toHaveBeenCalled()
  rerender(<ReaderContext {...desktop} selected={{ ...idle, state: 'awaiting-input', compactStatus: 'idle' }} />)
  expect(button('确认压缩')).toBeEnabled()
})

it('shows live Compact even without control capability and hides a stale observation on disconnect or offline', () => {
  const selected = { ...idle, compactStatus: 'compacting' as const }
  const { rerender } = render(<ReaderContext {...desktop} selected={selected} />)
  expect(button('compact')).toBeDisabled()
  expect(button(/^上下文/)).toHaveTextContent('压缩中')
  rerender(<ReaderContext {...desktop} selected={{ ...selected, compactModes: undefined }} mobile />)
  expect(button(/^上下文/)).toHaveTextContent('压缩中')
  rerender(<ReaderContext {...desktop} selected={selected} connected={false} />)
  expect(button(/^上下文/)).toHaveTextContent('连接中断 · 上次上报')
  expect(screen.queryByText('压缩中')).toBeNull()
  rerender(<ReaderContext {...desktop} selected={{ ...selected, online: false }} />)
  expect(button(/^上下文/)).toHaveTextContent('离线 · 上次上报')
  expect(screen.queryByText('压缩中')).toBeNull()
})

it('isolates confirmation, pending requests and late receipts by native target', async () => {
  const pending = Promise.withResolvers<Response>()
  const post = transport().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(Response.json({ status: 'submitted' }))
  const { rerender } = render(<ReaderContext {...desktop} />)
  click('compact')
  const sibling = { ...pi, sessionId: 'sibling' }
  rerender(<ReaderContext {...desktop} target={sibling} selected={{ ...idle, ...sibling }} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<ReaderContext {...desktop} />)
  click('compact')
  click('确认压缩')
  rerender(<ReaderContext {...touch} mobile={false} />)
  click('compact')
  click('确认压缩')
  expect(await screen.findByRole('status')).toHaveTextContent('已发起压缩')
  await act(async () => pending.resolve(Response.json({ status: 'rejected', reason: '旧会话' })))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('已发起压缩')
  expect(post).toHaveBeenCalledTimes(2)
})
