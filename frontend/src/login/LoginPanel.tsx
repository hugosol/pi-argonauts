import { useEffect, useRef, useState } from 'react'
import { InspectorHeading } from '../app/InspectorHeading'
import { MobileHeader } from '../app/MobileHeader'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import { useSecurityAction } from '../security/useSecurityAction'
import { getLoginStatus, updateLogin, type LoginAction, type LoginStatus } from './api'
import { credentialLabel, ProviderControls } from './ProviderControls'
import './login.css'

const modes = { managed: '自管模式', borrowed: '借用模式' }

function CredentialMode({ status, busy, submit }: { status: LoginStatus; busy: boolean; submit: (action: LoginAction) => void }) {
  const { mode, pendingMode, local, canSwitch, authFile } = status
  const next = mode === 'managed' ? 'borrowed' : 'managed'
  return <section className="inspector-sheet" aria-labelledby="login-mode">
    <h2 className="inspector-bar" id="login-mode">pi-durable · 模型服务登录</h2>
    <div className="login-content login-mode">
      <div className="login-stack">
        <div className="login-actions"><strong>{modes[mode]}</strong>{local && authFile && <code>{authFile}</code>}</div>
        <p>{mode === 'managed' ? '凭据独立于 Pi 和 OMP。更新后，Agent 从下一次模型请求起使用新凭据。'
          : '凭据由 Pi 管理。请在 Pi 中登录、更换账号或退出，然后刷新状态。'}</p>
        {!local && <p>远程入口只能查看已配置的服务商。请通过本机入口管理凭据或测试连接。</p>}
        {local && !canSwitch && <p>当前部署不支持在此切换模式。</p>}
        {pendingMode && <p className="login-warning" role="status">已保存{modes[pendingMode]}，重启服务后生效。重启前仍使用{modes[mode]}的凭据。</p>}
      </div>
      {local && canSwitch && <div className="login-stack login-switch">
        <NierButton disabled={busy} onClick={() => submit({ action: 'mode', mode: pendingMode ? mode : next })}>
          {pendingMode ? '撤销切换' : `切换到${modes[next]}`}
        </NierButton>
        <p>重启服务后切换，不复制或删除凭据。</p>
      </div>}
    </div>
  </section>
}

export function LoginPanel({ initialProvider }: { initialProvider?: string }) {
  const mobile = useIsMobile()
  const { run, error, busy } = useSecurityAction()
  const [status, setStatus] = useState<LoginStatus>()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(initialProvider)
  const [notice, setNotice] = useState('')
  const details = useRef<HTMLDivElement>(null)

  async function reload(signal?: AbortSignal) {
    const value = await getLoginStatus(signal)
    if (signal?.aborted) return
    setStatus(value)
    const first = value.providers.find(item => item.credential) ?? value.providers.find(item => item.id === 'openai-codex') ?? value.providers[0]
    setSelected(current => current ?? first?.id)
  }
  useEffect(() => {
    const abort = new AbortController()
    void run(() => reload(abort.signal), abort.signal)
    return () => abort.abort()
  }, [run])

  function refresh(message = '') {
    setNotice(message)
    void run(() => reload())
  }
  function submit(action: LoginAction) {
    setNotice('')
    void run(async () => {
      await updateLogin(action)
      if (action.action === 'test') {
        setNotice(`${action.provider}/${action.model} 连接测试成功。`)
        return
      }
      await reload()
      if (action.action === 'key') setNotice(`${action.provider} 已配置。尚未测试连接。`)
      if (action.action === 'logout') setNotice(`已退出 ${action.provider}。`)
    })
  }

  const refreshButton = <NierButton disabled={busy} onClick={() => refresh()}>刷新状态</NierButton>
  const providers = status?.providers ?? []
  const filter = query.trim().toLowerCase()
  const matches = filter ? providers.filter(item => item.id.toLowerCase().includes(filter) || item.name.toLowerCase().includes(filter)) : providers
  const provider = matches.find(item => item.id === selected)
  const configured = providers.filter(item => item.credential)
  const loaded = status !== undefined
  useEffect(() => {
    if (initialProvider && loaded) details.current?.focus()
  }, [initialProvider, loaded])

  return <div className="inspector model-login">
    {mobile ? <MobileHeader title="Login" primary={refreshButton} />
      : <InspectorHeading title="Login" meta={status && (status.local ? '本机入口' : '远程入口 · 只读')}>{refreshButton}</InspectorHeading>}
    {status && <CredentialMode status={status} busy={busy} submit={submit} />}
    {error && <p role="alert" className="inspector-note">{error}</p>}
    {busy && <p role="status" className="inspector-note">{status ? '正在处理……' : '正在读取模型服务登录状态……'}</p>}
    {status?.problem ? <p role="alert" className="inspector-note">{status.problem}</p> : status && (!status.local
      ? <section className="inspector-sheet" aria-labelledby="login-configured">
          <h2 className="inspector-bar" id="login-configured">已配置的服务商 · {configured.length}</h2>
          {configured.length ? <ul className="login-remote">{configured.map(item => <li key={item.id}>
            <span>{item.name} <code>{item.id}</code></span><strong>{credentialLabel(item)}</strong>
          </li>)}</ul> : <p className="inspector-note">尚未配置模型服务商。</p>}
        </section>
      : <section className="inspector-sheet" aria-labelledby="login-providers">
          <h2 className="inspector-bar" id="login-providers">模型服务商 <small>已配置 {configured.length} / {providers.length}</small></h2>
          <div className="login-grid">
            <div className="login-directory nier-form">
              <div className="login-content"><input type="search" aria-label="搜索服务商" placeholder="搜索服务商" disabled={busy}
                value={query} onChange={event => setQuery(event.target.value)} /></div>
              <div className="login-list">
                {matches.map(item => <button key={item.id} type="button" aria-pressed={item.id === selected}
                  aria-label={`${item.name}（${item.id}）`} aria-description={credentialLabel(item)} disabled={busy} onClick={() => {
                    setSelected(item.id)
                    setNotice('')
                    if (mobile) details.current?.scrollIntoView?.({ block: 'nearest' })
                  }}>
                  <span>{item.name}<small>{item.id}</small></span>
                  <span data-configured={!!item.credential}>{item.credential ? '已配置' : '未配置'}</span>
                </button>)}
                {!matches.length && <p className="inspector-note">没有匹配的服务商。</p>}
              </div>
            </div>
            <div className="login-content login-detail" tabIndex={-1} ref={details}>
              {provider ? <ProviderControls key={provider.id} provider={provider} busy={busy} submit={submit}
                managed={status.mode === 'managed'} onAuthorized={() => refresh('Codex 已授权。')} />
                : <p>{!filter && selected ? `当前目录中没有服务商 ${selected}。` : '请选择服务商。'}</p>}
              {notice && (!filter || provider) && <p role="status" className="login-notice">{notice}</p>}
            </div>
          </div>
        </section>)}
  </div>
}
