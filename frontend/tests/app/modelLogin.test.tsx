import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { LoginPanel } from '../../src/login/LoginPanel'
import type { LoginStatus } from '../../src/login/api'

const codex = { id: 'openai-codex', name: 'Codex', credential: null, apiKey: false, models: ['model-a'] }
const openai = { id: 'openai', name: 'OpenAI', credential: null, apiKey: true, models: ['model-a', 'model-b'] }
const ready: LoginStatus = {
  local: true, canSwitch: true, mode: 'managed', pendingMode: null,
  authFile: 'owned/managed/auth.json', problem: null, providers: [codex, openai],
}
const done = { status: 'done' }

function setup(status: LoginStatus, reply: (body: Record<string, string>) => Response | Promise<Response>) {
  const actions: Record<string, string>[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/model-login') throw new Error('Unexpected request')
    if (!init.method || init.method === 'GET') return Response.json(status)
    const body = JSON.parse(String(init.body))
    actions.push(body)
    return reply(body)
  })
  const page = render(<LoginPanel />)
  return { user: userEvent.setup(), actions, page }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('saves a literal key without testing, then tests only the confirmed physical model and confirms logout', async () => {
  const status = { ...ready }
  const { user, actions } = setup(status, body => {
    if (body.action === 'key') status.providers = [codex, { ...openai, credential: 'api_key' }]
    if (body.action === 'logout') status.providers = [codex, openai]
    return Response.json(done)
  })
  await user.type(await screen.findByRole('searchbox', { name: '搜索服务商' }), 'OPENAI')
  await user.click(screen.getByRole('button', { name: 'OpenAI（openai）' }))
  const input = screen.getByLabelText('API Key')
  expect(input).toHaveAttribute('type', 'password')
  await user.type(input, 'owned-key')
  await user.click(screen.getByRole('button', { name: '保存 API Key' }))
  expect(await screen.findByText('已配置 · API Key')).toBeVisible()
  expect(input).toHaveValue('')
  expect(actions).toEqual([{ action: 'key', provider: 'openai', key: 'owned-key' }])
  expect(screen.queryByLabelText('测试模型')).toBeNull()
  await user.click(screen.getByRole('button', { name: '测试连接' }))
  expect(screen.getByText(/可能产生费用/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: '取消测试' }))
  expect(actions.map(item => item.action)).toEqual(['key'])
  await user.click(screen.getByRole('button', { name: '测试连接' }))
  await user.type(screen.getByLabelText('搜索测试模型'), 'model-b')
  expect(screen.getByLabelText('测试模型')).toHaveValue('model-b')
  await user.click(screen.getByRole('button', { name: '确认测试' }))
  expect(await screen.findByText('openai/model-b 连接测试成功。')).toBeVisible()
  expect(actions[1]).toEqual({ action: 'test', provider: 'openai', model: 'model-b' })
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  await user.click(screen.getByRole('button', { name: '退出登录' }))
  expect(actions).toHaveLength(2)
  await user.click(screen.getByRole('button', { name: '退出登录' }))
  expect(await screen.findByText('已退出 openai。')).toBeVisible()
  expect(actions[2]).toEqual({ action: 'logout', provider: 'openai' })
  expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull()
})

it('keeps the borrowed file active through a pending switch and lets the user revoke the switch', async () => {
  const status: LoginStatus = { ...ready, mode: 'borrowed', authFile: 'owned/pi/auth.json', providers: [{ ...openai, credential: 'api_key' }] }
  const { actions, user } = setup(status, body => {
    status.pendingMode = body.mode === 'managed' ? 'managed' : null
    return Response.json(done)
  })
  await user.click(await screen.findByRole('button', { name: '切换到自管模式' }))
  expect(await screen.findByText(/已保存自管模式，重启服务后生效/)).toBeVisible()
  expect(screen.getByText('owned/pi/auth.json')).toBeVisible()
  expect(screen.getByText(/请在 Pi 中登录/)).toBeVisible()
  expect(screen.queryByLabelText('API Key')).toBeNull()
  expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull()
  expect(screen.getByRole('button', { name: '测试连接' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: '撤销切换' }))
  expect(await screen.findByRole('button', { name: '切换到自管模式' })).toBeEnabled()
  expect(actions).toEqual([{ action: 'mode', mode: 'managed' }, { action: 'mode', mode: 'borrowed' }])
})

it('keeps switching available when the current credential file cannot be read', async () => {
  const { user } = setup({ ...ready, problem: '凭据文件不可读。', providers: [] }, () =>
    Response.json({ message: '无法保存配置。' }, { status: 409 }))
  expect(await screen.findByText('凭据文件不可读。')).toBeVisible()
  await user.click(screen.getByRole('button', { name: '切换到借用模式' }))
  expect(await screen.findByText('无法保存配置。')).toBeVisible()
  expect(screen.queryByText(/已保存借用模式/)).toBeNull()
})

it('exposes only configured status to remote users even for a managed service', async () => {
  const { actions } = setup({ ...ready, local: false, canSwitch: false, authFile: null,
    providers: [{ ...codex, credential: 'oauth', models: [] }] }, () => Response.json(done))
  expect(await screen.findByText(/远程入口只能查看/)).toBeVisible()
  expect(screen.getByText('已配置 · OAuth')).toBeVisible()
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['刷新状态'])
  expect(screen.queryByLabelText('API Key')).toBeNull()
  expect(actions).toEqual([])
})

it.each(['cloudflare-workers-ai', 'cloudflare-ai-gateway'])('requires only the Cloudflare routing fields needed by %s', async id => {
  const { user, actions } = setup({ ...ready, providers: [{ ...openai, id }] }, () =>
    Response.json({ message: '请检查密钥。' }, { status: 400 }))
  await user.type(await screen.findByLabelText('Cloudflare Account ID'), 'owned-account')
  const gateway = id === 'cloudflare-ai-gateway'
  if (gateway) await user.type(screen.getByLabelText('Cloudflare Gateway ID'), 'owned-gateway')
  else expect(screen.queryByLabelText('Cloudflare Gateway ID')).toBeNull()
  await user.type(screen.getByLabelText('API Key'), 'owned-key')
  await user.click(screen.getByRole('button', { name: '保存 API Key' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('请检查密钥。')
  expect(actions).toEqual([{ action: 'key', provider: id, key: 'owned-key', accountId: 'owned-account',
    ...(gateway && { gatewayId: 'owned-gateway' }) }])
  expect(screen.getByLabelText('API Key')).toHaveValue('')
})

const challenge = { status: 'pending', id: 'owned-attempt', url: 'https://provider.invalid/authorize?state=owned' }

it('guides the user through a blocked popup, rejects a bare code and polls after the complete callback', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const status = { ...ready }
  const { actions } = setup(status, body => {
    if (body.action === 'codex') return Response.json(challenge)
    if (body.action === 'callback') return Response.json({ status: 'pending', id: challenge.id })
    status.providers = [{ ...codex, credential: 'oauth' }, openai]
    return Response.json(done)
  })
  const start = await screen.findByRole('button', { name: '登录 Codex' })
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(start) })
  expect(open).toHaveBeenCalledWith(challenge.url, '_blank', 'noopener,noreferrer')
  const modal = within(screen.getByRole('dialog', { name: 'Codex 订阅授权' }))
  const fallback = modal.getByRole('link', { name: '打开 Codex 授权页' })
  expect(fallback).toHaveAttribute('href', challenge.url)
  expect(fallback).toHaveAttribute('rel', 'noopener noreferrer')
  expect(modal.getByText(/请勿分享该网址/)).toBeVisible()
  const input = modal.getByLabelText('完整回调网址')
  fireEvent.change(input, { target: { value: 'bare-code' } })
  fireEvent.click(modal.getByRole('button', { name: '提交回调网址' }))
  expect(modal.getByRole('alert')).toHaveTextContent('不能只填授权码')
  expect(actions).toEqual([{ action: 'codex' }])
  const url = 'http://localhost:1455/auth/callback?code=owned-code&state=owned'
  fireEvent.change(input, { target: { value: url } })
  await act(async () => { fireEvent.click(modal.getByRole('button', { name: '提交回调网址' })) })
  expect(modal.queryByLabelText('完整回调网址')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(actions).toEqual([{ action: 'codex' }, { action: 'callback', id: challenge.id, url }, { action: 'poll', id: challenge.id }])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('已配置 · OAuth')).toBeVisible()
  expect(location.href).not.toContain('owned-code')
})

it('stops polling on cancellation and ignores a late completion', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  const poll = Promise.withResolvers<Response>()
  const { actions } = setup(ready, body => body.action === 'poll' ? poll.promise : Response.json(body.action === 'codex' ? challenge : done))
  const start = await screen.findByRole('button', { name: '登录 Codex' })
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(start) })
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  fireEvent.click(screen.getByRole('button', { name: '取消授权' }))
  await act(async () => { poll.resolve(Response.json(done)); await vi.advanceTimersByTimeAsync(3000) })
  expect(actions).toEqual([{ action: 'codex' }, { action: 'poll', id: challenge.id }, { action: 'cancel', id: challenge.id }])
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Codex 已授权。')).toBeNull()
})

it('cancels an authorization that starts after leaving Login without opening its link', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const response = Promise.withResolvers<Response>()
  const { user, page, actions } = setup(ready, body => body.action === 'codex' ? response.promise : Response.json(done))
  await user.click(await screen.findByRole('button', { name: '登录 Codex' }))
  page.unmount()
  await act(async () => { response.resolve(Response.json(challenge)) })
  expect(actions).toEqual([{ action: 'codex' }, { action: 'cancel', id: challenge.id }])
  expect(open).not.toHaveBeenCalled()
})

it('completes Codex automatically without a callback or an extra model request', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  const status = { ...ready }
  const { actions } = setup(status, body => {
    if (body.action === 'codex') return Response.json(challenge)
    status.providers = [{ ...codex, credential: 'oauth' }, openai]
    return Response.json(done)
  })
  const start = await screen.findByRole('button', { name: '登录 Codex' })
  vi.useFakeTimers()
  await act(async () => { fireEvent.click(start) })
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(actions).toEqual([{ action: 'codex' }, { action: 'poll', id: challenge.id }])
  expect(screen.getByRole('button', { name: '重新授权 Codex' })).toBeEnabled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
