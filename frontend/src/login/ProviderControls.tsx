import { useState, type SubmitEvent } from 'react'
import { NierButton } from '../app/NierButton'
import { CodexLogin } from './CodexLogin'
import type { LoginAction, Provider } from './api'

type Controls = {
  provider: Provider
  busy: boolean
  submit: (action: LoginAction) => void
}

export function credentialLabel(provider: Provider) {
  if (!provider.credential) return '未配置'
  return provider.credential === 'api_key' ? '已配置 · API Key' : '已配置 · OAuth'
}

function KeyForm({ provider, busy, submit }: Controls) {
  const gateway = provider.id === 'cloudflare-ai-gateway'
  const account = gateway || provider.id === 'cloudflare-workers-ai'
  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (provider.credential && !window.confirm(`确认替换 ${provider.name} 的现有凭据？`))) return
    const fields = new FormData(event.currentTarget)
    event.currentTarget.reset()
    submit({ action: 'key', provider: provider.id, key: String(fields.get('key')),
      ...(account && { accountId: String(fields.get('accountId')).trim() }),
      ...(gateway && { gatewayId: String(fields.get('gatewayId')).trim() }) })
  }
  return <form className="login-stack nier-form" autoComplete="off" onSubmit={save}>
    {account && <label>Cloudflare Account ID<input name="accountId" required disabled={busy} spellCheck={false} /></label>}
    {gateway && <label>Cloudflare Gateway ID<input name="gatewayId" required disabled={busy} spellCheck={false} /></label>}
    <label>API Key<input name="key" type="password" autoComplete="new-password" required disabled={busy} spellCheck={false} /></label>
    <p>只填写密钥原文。保存不会发起模型请求。</p>
    <div className="login-actions">
      <NierButton type="submit" variant="primary" disabled={busy}>{provider.credential ? '替换 API Key' : '保存 API Key'}</NierButton>
    </div>
  </form>
}

function ConnectionTest({ provider, busy, submit, close }: Controls & { close: () => void }) {
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')
  const filter = query.trim().toLowerCase()
  const models = filter ? provider.models.filter(model => model.toLowerCase().includes(filter)) : provider.models
  const model = models.includes(choice) ? choice : models[0]
  return <section className="login-test login-stack nier-form" aria-label="测试连接">
    <strong>测试连接</strong>
    <p>仅用于本次测试，不改变 Task 或 Agent 选择的模型。</p>
    <label>搜索测试模型<input type="search" disabled={busy} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label>测试模型<select value={model ?? ''} disabled={busy || !model} onChange={event => setChoice(event.target.value)}>
      {models.map(id => <option key={id} value={id}>{id}</option>)}
      {!model && <option value="">没有匹配的模型</option>}
    </select></label>
    <p className="login-warning">确认后将使用已保存的凭据，向 {provider.name} 发送一次模型请求，可能产生费用。</p>
    <div className="login-actions">
      <NierButton variant="warning" disabled={busy || !model} onClick={() => {
        close()
        submit({ action: 'test', provider: provider.id, model })
      }}>确认测试</NierButton>
      <NierButton disabled={busy} onClick={close}>取消测试</NierButton>
    </div>
  </section>
}

export function ProviderControls({ provider, busy, submit, managed, onAuthorized }: Controls & {
  managed: boolean; onAuthorized: () => void
}) {
  const [testing, setTesting] = useState(false)
  const codex = provider.id === 'openai-codex'
  return <>
    <div className="login-provider-heading">
      <div><h3>{provider.name}</h3><code>{provider.id}</code></div>
      <strong data-configured={!!provider.credential}>{credentialLabel(provider)}</strong>
    </div>
    {codex && <p>Codex 订阅与 OpenAI API Key 分开登录，可以同时使用。</p>}
    {managed && (codex
      ? <CodexLogin configured={!!provider.credential} disabled={busy} onDone={onAuthorized} />
      : provider.apiKey && <KeyForm provider={provider} busy={busy} submit={submit} />)}
    {provider.credential && <>
      <div className="login-actions">
        {!provider.models.length ? <p>没有可用于测试的模型。</p> : !testing &&
          <NierButton disabled={busy} onClick={() => setTesting(true)}>测试连接</NierButton>}
        {managed && <NierButton disabled={busy} variant="danger" onClick={() => {
          if (window.confirm(`确认退出 ${provider.name}？下次模型请求将无法使用这份凭据。`)) {
            submit({ action: 'logout', provider: provider.id })
          }
        }}>退出登录</NierButton>}
      </div>
      {testing && provider.models.length > 0 && <ConnectionTest provider={provider} busy={busy} submit={submit} close={() => setTesting(false)} />}
    </>}
  </>
}
