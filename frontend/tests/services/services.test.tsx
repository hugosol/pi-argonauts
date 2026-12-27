import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { fetchServices, type Service } from '../../src/controllers/serviceController'
import { ServicePanel } from '../../src/services/ServicePanel'
import { FakeSessionEventSource, resetFakeEventSources } from '../support/fakeSessionEventSource'

const service: Service = {
  id: 'preview', name: '预览', description: '本地文档', workingDirectory: 'C:\\docs', useProxy: false,
  startCommand: 'start.cmd', stopCommand: 'stop.cmd', urlMode: 'command', urls: [], urlCommand: 'get-link.cmd',
  urlPattern: 'visit: (https?://\\S+)', managed: false, busy: false, canOpen: true,
}

function show(services: Service[], mutate: (url: string, init: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('EventSource', FakeSessionEventSource)
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url === '/api/services' && !init.method) return Promise.resolve(Response.json({ services }))
    return Promise.resolve(mutate(url, init))
  })
  render(<ServicePanel disabled={false} onShutdown={vi.fn()} />)
  return userEvent.setup()
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetFakeEventSources()
})

it('keeps unmanaged stop opt-in, locks only the pending card, and never replays a failed command', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  let finish!: (response: Response) => void
  const reply = new Promise<Response>(resolve => { finish = resolve })
  const mutate = vi.fn(() => reply)
  const user = show([service, { ...service, id: 'alt', name: '其他', stopCommand: '', canOpen: false }], mutate)
  const card = within(await screen.findByRole('article', { name: '预览' }))
  const other = within(screen.getByRole('article', { name: '其他' }))
  expect(card.getByText('未托管')).toBeVisible()
  expect(other.getByRole('button', { name: '停止' })).toBeDisabled()
  expect(other.getByRole('button', { name: '打开' })).toBeDisabled()
  const stop = card.getByRole('button', { name: '停止' })
  await user.click(stop)
  expect(mutate).not.toHaveBeenCalled()
  await user.dblClick(stop)
  expect(stop).toBeDisabled()
  expect(card.getByRole('switch')).toBeDisabled()
  expect(other.getByRole('switch')).toBeEnabled()
  expect(other.getByRole('button', { name: '启动' })).toBeEnabled()
  expect(mutate).toHaveBeenCalledWith('/api/services/preview/stop', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ confirmUnmanaged: true }),
  }))
  await act(async () => finish(Response.json({ code: 'busy', message: '忙碌' }, { status: 409 })))
  expect(screen.getByRole('alert')).toHaveTextContent('预览 · 停止')
  expect(stop).toBeEnabled()
  expect(mutate).toHaveBeenCalledTimes(1)
})

it('keeps the saved proxy setting after a rejected inline change', async () => {
  const user = show([service], () => Response.json({}, { status: 409 }))
  const toggle = await screen.findByRole('switch', { name: '预览 使用代理' })
  await user.click(toggle)
  expect(screen.getByRole('alert')).toHaveTextContent('预览 · 修改代理')
  expect(toggle).not.toBeChecked()
  expect(toggle).toBeEnabled()
})

it.each([undefined, 'false'])('rejects service rows with useProxy set to %s', async useProxy => {
  vi.stubGlobal('fetch', async () => Response.json({ services: [{ ...service, useProxy }] }))
  await expect(fetchServices(new AbortController().signal)).rejects.toThrow('服务列表格式错误')
})

it.each([{ status: 400, code: 'unexpected' }, { status: 502, code: 'service-proxy' }])(
  'hides unexpected command diagnostics for HTTP $status with code $code', async ({ status, code }) => {
    const user = show([{ ...service, useProxy: true }], () => Response.json({ code, message: 'private-output' }, { status }))
    await user.click(await screen.findByRole('button', { name: '启动' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(`HTTP ${status}`)
    expect(alert).not.toHaveTextContent('private-output')
  },
)

it('reacts to management changes and submits only editable metadata over the current configuration', async () => {
  const rows = [{ ...service, busy: true }]
  const mutate = vi.fn((_url: string, _init: RequestInit) => Response.json({}))
  const confirm = vi.fn()
  vi.stubGlobal('confirm', confirm)
  const user = show(rows, mutate)
  const card = within(await screen.findByRole('article', { name: '预览' }))
  expect(card.getByRole('button', { name: '编辑' })).toBeDisabled()
  rows[0] = { ...service, managed: true, useProxy: true, stopCommand: '' }
  await act(async () => FakeSessionEventSource.instances[0].emitRaw('message', 'changed'))
  expect(card.getByText('托管中')).toBeVisible()
  expect(card.getByRole('button', { name: '启动' })).toBeDisabled()
  expect(card.queryByRole('switch')).toBeNull()
  expect(card.getByText('已开启')).toBeVisible()
  expect(card.getByRole('button', { name: '删除' })).toBeDisabled()
  await user.click(card.getByRole('button', { name: '编辑' }))
  const dialog = within(screen.getByRole('dialog', { name: '编辑服务' }))
  expect(dialog.queryByRole('checkbox', { name: '使用代理' })).toBeNull()
  expect(dialog.getByText('已开启')).toBeVisible()
  expect(dialog.getByLabelText('启动命令')).toBeDisabled()
  expect(dialog.getByRole('combobox')).toBeDisabled()
  await user.type(dialog.getByLabelText('服务名称'), '网站')
  await user.click(dialog.getByRole('button', { name: '保存' }))
  expect(mutate).toHaveBeenCalledWith('/api/services/preview', expect.objectContaining({ method: 'PUT' }))
  expect(JSON.parse(String(mutate.mock.calls[0][1].body))).toEqual({
    name: '预览网站', description: '本地文档', workingDirectory: 'C:\\docs', useProxy: true, startCommand: 'start.cmd', stopCommand: '',
    urlMode: 'command', urls: [], urlCommand: 'get-link.cmd', urlPattern: 'visit: (https?://\\S+)',
  })
  await user.click(card.getByRole('button', { name: '停止' }))
  expect(confirm).not.toHaveBeenCalled()
  expect(mutate).toHaveBeenCalledWith('/api/services/preview/stop', expect.objectContaining({ body: JSON.stringify({ confirmUnmanaged: false }) }))
})

it('saves only the selected address source and preserves multiple fixed URLs in order', async () => {
  const mutate = vi.fn((_url: string, _init: RequestInit) => Response.json({}))
  const user = show([], mutate)
  await user.click(screen.getByRole('button', { name: '新增服务' }))
  const form = within(screen.getByRole('dialog', { name: '新增服务' }))
  await user.type(form.getByLabelText('服务名称'), 'Demo')
  await user.type(form.getByLabelText('启动命令'), 'demo.cmd')
  const mode = form.getByRole('combobox')
  await user.selectOptions(mode, 'command')
  await user.type(form.getByLabelText('获取链接命令'), 'demo-url.cmd')
  await user.selectOptions(mode, 'output')
  expect(form.queryByLabelText('获取链接命令')).toBeNull()
  await user.type(form.getByLabelText('地址提取正则表达式'), 'URL=(.*)')
  await user.selectOptions(mode, 'fixed')
  expect(form.queryByLabelText('地址提取正则表达式')).toBeNull()
  fireEvent.change(form.getByLabelText('固定地址'), { target: { value: ' https://one.local/ \n\nhttp://two.local:8080' } })
  await user.click(form.getByRole('button', { name: '保存' }))
  expect(mutate).toHaveBeenCalledWith('/api/services', expect.objectContaining({ method: 'POST' }))
  expect(JSON.parse(String(mutate.mock.calls[0][1].body))).toEqual({
    name: 'Demo', description: '', workingDirectory: '', useProxy: false, startCommand: 'demo.cmd', stopCommand: '',
    urlMode: 'fixed', urls: ['https://one.local/', 'http://two.local:8080'], urlCommand: '', urlPattern: '',
  })
})

it('offers safe labels after resolving links and never reruns the command for selection or popup recovery', async () => {
  const urls = ['https://example.test/path-secret?token=query-secret', 'https://example.test/#fragment-secret']
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  const open = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce(null).mockReturnValue(tab)
  vi.stubGlobal('open', open)
  const mutate = vi.fn(() => Response.json({ urls }))
  const user = show([service], mutate)
  await user.click(await screen.findByRole('button', { name: '打开' }))
  const picker = screen.getByRole('group', { name: '选择网页' })
  expect(picker.outerHTML).not.toContain('secret')
  const second = within(picker).getByRole('button', { name: /地址 2/ })
  await user.click(second)
  expect(picker).toHaveTextContent('允许弹出窗口')
  await user.click(second)
  expect(tab.opener).toBeNull()
  expect(tab.location.replace).toHaveBeenCalledWith(urls[1])
  expect(mutate).toHaveBeenCalledTimes(1)
  expect(mutate).toHaveBeenCalledWith('/api/services/preview/links', expect.objectContaining({ method: 'POST', cache: 'no-store' }))
  expect(screen.queryByRole('group', { name: '选择网页' })).toBeNull()
})

it('opens a single resolved link without another click and removes configuration only after confirmation', async () => {
  const rows = [service]
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  const url = 'https://example.test/entry?token=secret'
  vi.stubGlobal('open', () => tab)
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  const user = show(rows, (path, init) => {
    if (path === '/api/services/preview/links') return Response.json({ urls: [url] })
    if (path === '/api/services/preview' && init.method === 'DELETE') rows.pop()
    return Response.json({})
  })
  await user.click(await screen.findByRole('button', { name: '打开' }))
  expect(tab.location.replace).toHaveBeenCalledWith(url)
  expect(tab.close).not.toHaveBeenCalled()
  const remove = screen.getByRole('button', { name: '删除' })
  await user.click(remove)
  expect(rows).toEqual([service])
  await user.click(remove)
  expect(await screen.findByText('暂无服务')).toBeVisible()
})

it('reserves an isolated tab before resolution and closes it rather than navigating to unsafe output', async () => {
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  let finish!: (response: Response) => void
  const reply = new Promise<Response>(resolve => { finish = resolve })
  const user = show([service], () => reply)
  await user.click(await screen.findByRole('button', { name: '打开' }))
  expect(tab.opener).toBeNull()
  expect(tab.location.replace).not.toHaveBeenCalled()
  await act(async () => finish(Response.json({ urls: ['javascript:secret()'] })))
  expect(tab.close).toHaveBeenCalledOnce()
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).not.toHaveTextContent('secret')
})
