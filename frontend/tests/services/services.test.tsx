/// <reference types="vitest/jsdom" />
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import { fetchServices, serviceLinks, type Service } from '../../src/controllers/serviceController'
import { ServicePanel } from '../../src/services/ServicePanel'
import { FakeSessionEventSource, resetFakeEventSources } from '../support/fakeSessionEventSource'

vi.mock('../../src/security/eventStream', () => ({ openEventStream: (url: string) => new FakeSessionEventSource(url) }))

const service: Service = {
  id: 'preview', name: '预览', description: '本地文档', workingDirectory: 'C:\\docs', useProxy: false,
  startCommand: 'start.cmd', stopCommand: 'stop.cmd', urlMode: 'command', urls: [], urlCommand: 'get-link.cmd',
  urlPattern: 'visit: (https?://\\S+)', managed: false, busy: false, canOpen: true,
}

function resolved(urls: string[], localBrowser = true, localIps: string[] = []) {
  return Response.json({ urls, localBrowser, localIps })
}

function show(services: Service[], mutate: (url: string, init: RequestInit) => Response | Promise<Response>) {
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
  expect(other.getByRole('button', { name: '获取网址' })).toBeDisabled()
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

it.each(['192.168.1.100', 'panel.example.test', '100.64.1.20', '[2001:db8::1]'])(
  'uses the remote page host %s and deduplicates only complete matching URLs', async hostname => {
    const original = window.location.href
    onTestFinished(() => jsdom.reconfigure({ url: original }))
    jsdom.reconfigure({ url: `http://${hostname}:51000/` })
    const hosts = ['localhost', '127.0.0.2', '0.0.0.0', '[::]', '[::1]', 'MY-streaming.local.', '192.168.1.101', '[2001:db8::2]']
    const urls = hosts.map(host => `http://${host}:51001/login?k=a%20b#one`)
    urls.splice(1, 0, 'https://external.example/login', 'http://192.168.1.102:51001/')
    urls.push('http://localhost:51001/login?k=a%20b#two', 'http://127.example.org:51001/')
    vi.stubGlobal('fetch', async () => resolved(urls, false, ['192.168.1.101', '2001:db8::2']))
    expect((await serviceLinks('preview')).map(url => url.href)).toEqual([
      `http://${hostname}:51001/login?k=a%20b#one`, 'https://external.example/login', 'http://192.168.1.102:51001/',
      `http://${hostname}:51001/login?k=a%20b#two`, 'http://127.example.org:51001/',
    ])
  },
)

it('previews a single final address and opens it without fetching it again', async () => {
  const urls = ['http://my-streaming.local:51001/login?token=private#secret', 'http://localhost:51001/login?token=private#secret']
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  const open = vi.fn(() => tab)
  vi.stubGlobal('open', open)
  const mutate = vi.fn(() => resolved(urls))
  const user = show([{ ...service, urlMode: 'fixed', urls }], mutate)
  const preview = await screen.findByRole('button', { name: '预览网址' })
  await user.click(preview)
  expect(preview).toHaveAttribute('aria-expanded', 'true')
  const picker = screen.getByRole('group', { name: '选择网页' })
  expect(picker).toHaveTextContent('http://127.0.0.1:51001/login?token=***#…')
  expect(picker.outerHTML).not.toMatch(/private|secret|localhost|my-streaming/)
  expect(open).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '打开' }))
  expect(tab.location.replace).toHaveBeenCalledWith('http://127.0.0.1:51001/login?token=private#secret')
  expect(mutate).toHaveBeenCalledTimes(1)
  await user.click(preview)
  await user.click(preview)
  expect(screen.queryByRole('group', { name: '选择网页' })).toBeNull()
  await user.click(screen.getByRole('button', { name: '打开' }))
  expect(tab.location.replace).toHaveBeenCalledTimes(2)
})

it('keeps distinct addresses selectable and hides copying without clipboard write support', async () => {
  const urls = ['http://localhost:51001/one', 'http://localhost:51001/two']
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  const user = show([{ ...service, urlMode: 'fixed', urls }], () => resolved(urls))
  vi.stubGlobal('navigator', { clipboard: {} })
  await user.click(await screen.findByRole('button', { name: '打开' }))
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(tab.close).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: /复制地址/ })).toBeNull()
  await user.click(screen.getByRole('button', { name: /^地址 2/ }))
  expect(tab.location.replace).toHaveBeenCalledWith('http://127.0.0.1:51001/two')
})

it('copies a full command URL without regenerating it and fetches a new one after collapse', async () => {
  const open = vi.fn()
  vi.stubGlobal('open', open)
  let generation = 0
  const user = show([service], () => resolved([`http://my-streaming.local:51001/login?token=secret${++generation}#key`]))
  const get = await screen.findByRole('button', { name: '获取网址' })
  for (const n of [1, 2]) {
    await user.click(get)
    expect(get).toBeDisabled()
    const picker = screen.getByRole('group', { name: '选择网页' })
    expect(picker.outerHTML).not.toMatch(/secret|#key/)
    await user.click(within(picker).getByRole('button', { name: '复制地址 1' }))
    expect(await navigator.clipboard.readText()).toBe(`http://127.0.0.1:51001/login?token=secret${n}#key`)
    expect(generation).toBe(n)
    await user.click(within(picker).getByRole('button', { name: '收起' }))
  }
  expect(open).not.toHaveBeenCalled()
})

it('offers safe labels after resolving links and never reruns the command for selection or popup recovery', async () => {
  const urls = ['https://example.test/path-secret?token=query-secret', 'https://example.test/#fragment-secret']
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  const open = vi.fn().mockReturnValueOnce(null).mockReturnValue(tab)
  vi.stubGlobal('open', open)
  const mutate = vi.fn(() => resolved(urls))
  const user = show([service], mutate)
  await user.click(await screen.findByRole('button', { name: '获取网址' }))
  expect(open).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '预览网址' })).toBeNull()
  const picker = screen.getByRole('group', { name: '选择网页' })
  expect(picker.outerHTML).not.toContain('secret')
  const second = within(picker).getByRole('button', { name: /^地址 2/ })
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
  const rows: Service[] = [{ ...service, urlMode: 'output' }]
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  const url = 'https://example.test/entry?token=secret'
  vi.stubGlobal('open', () => tab)
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  const user = show(rows, (path, init) => {
    if (path === '/api/services/preview/links') return resolved([url])
    if (path === '/api/services/preview' && init.method === 'DELETE') rows.pop()
    return Response.json({})
  })
  await user.click(await screen.findByRole('button', { name: '打开' }))
  expect(tab.location.replace).toHaveBeenCalledWith(url)
  expect(tab.close).not.toHaveBeenCalled()
  const remove = screen.getByRole('button', { name: '删除' })
  await user.click(remove)
  expect(rows).toEqual([{ ...service, urlMode: 'output' }])
  await user.click(remove)
  expect(await screen.findByText('暂无服务')).toBeVisible()
})

it('reserves an isolated tab before resolution and closes it rather than navigating to unsafe output', async () => {
  const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  let finish!: (response: Response) => void
  const reply = new Promise<Response>(resolve => { finish = resolve })
  const user = show([{ ...service, urlMode: 'output' }], () => reply)
  await user.click(await screen.findByRole('button', { name: '打开' }))
  expect(tab.opener).toBeNull()
  expect(tab.location.replace).not.toHaveBeenCalled()
  await act(async () => finish(resolved(['javascript:secret()'])))
  expect(tab.close).toHaveBeenCalledOnce()
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).not.toHaveTextContent('secret')
})
