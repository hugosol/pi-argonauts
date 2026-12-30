import { useCallback, useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { NierButton } from '../app/NierButton'
import { getRemote, refreshRemote, saveRemote, type RemoteSettings, type RemoteStatus } from './api'
import { useSecurityAction } from './useSecurityAction'

const modes = { off: '关闭', tailscale: 'Tailscale', custom: '自定义代理' }

function RemoteForm({ status, busy, save, refresh }: {
  status: RemoteStatus; busy: boolean; save: (next: RemoteSettings) => void; refresh: () => void
}) {
  const [mode, setMode] = useState(status.mode)
  const [port, setPort] = useState(String(status.port))
  const [origin, setOrigin] = useState(status.mode === 'custom' ? status.origin ?? '' : '')
  const dirty = status.mode !== mode || (mode === 'tailscale' && status.port !== Number(port)) ||
    (mode === 'custom' && status.origin !== origin.trim())
  return <form className="security-content nier-form" onSubmit={event => {
    event.preventDefault()
    save({ mode, port: mode === 'tailscale' ? Number(port) : status.port, origin: mode === 'custom' ? origin.trim() : null })
  }}>
    <label>远程访问模式
      <select value={mode} disabled={busy} onChange={event => setMode(event.target.value as RemoteSettings['mode'])}>
        {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    {mode === 'tailscale' && <>
      <label>Serve HTTPS 端口<input required type="number" min={1} max={65535} disabled={busy}
        value={port} onChange={event => setPort(event.target.value)} /></label>
      <p>由 Pi-Argonauts 管理 Tailscale Serve，首次保存时绑定本机 MagicDNS 域名。更换域名前请先关闭远程访问。</p>
    </>}
    {mode === 'custom' && <>
      <label>外部 HTTPS 来源<input required type="url" autoComplete="off" spellCheck={false} disabled={busy}
        value={origin} placeholder="https://host.example:8443" onChange={event => setOrigin(event.target.value)} /></label>
      <p>请自行管理同机代理和证书。仅填一个独立的 HTTPS 来源，包含非默认端口，不含路径。</p>
    </>}
    <div className="security-actions">
      <NierButton variant="primary" type="submit" disabled={busy || !dirty}>保存远程访问</NierButton>
      {status.mode !== 'off' && <NierButton disabled={busy || dirty} onClick={refresh}>重新检查入口</NierButton>}
    </div>
  </form>
}

export function RemoteAccess({ local, onOriginChange }: { local: boolean; onOriginChange: (origin: string | null) => void }) {
  const [status, setStatus] = useState<RemoteStatus>()
  const [showQr, setShowQr] = useState(false)
  const { busy, error, run } = useSecurityAction()
  const update = useCallback((read: () => Promise<RemoteStatus>, signal?: AbortSignal) => run(async () => {
    const value = await read()
    if (signal?.aborted) return
    setStatus(value)
    setShowQr(false)
    onOriginChange(value.active ? value.origin : null)
  }, signal), [run, onOriginChange])
  useEffect(() => {
    const abort = new AbortController()
    void update(() => getRemote(abort.signal), abort.signal)
    return () => abort.abort()
  }, [update])

  return <section className="inspector-sheet" aria-labelledby="remote-access">
    <h2 className="inspector-bar" id="remote-access">远程访问</h2>
    <div className="security-content">
      <p>仅限可信网络，不要直接暴露到公网。关闭远程入口不会撤销已有登录。</p>
      {busy && <p role="status">正在检查远程入口……</p>}
      {status && <>
        <div role="status" className="security-status" data-state={status.mode === 'off' ? 'off' : status.active ? 'on' : 'unavailable'}>
          <strong>{status.mode === 'off' ? '远程访问已关闭' : `${modes[status.mode]} · ${status.active ? '已启用' : '不可用'}`}</strong>
          {status.origin && <code>{status.origin}</code>}
          {status.message && <p>{status.message}</p>}
        </div>
        {status.active && status.origin && <div>
          <NierButton aria-expanded={showQr} onClick={() => setShowQr(!showQr)}>普通网址二维码（不含登录凭据）</NierButton>
          {showQr && <QRCodeSVG role="img" aria-label="普通网址二维码" value={status.origin} size={168} marginSize={4} />}
        </div>}
        {local ? <RemoteForm key={`${status.mode}:${status.port}:${status.origin}`} status={status} busy={busy}
          save={settings => void update(() => saveRemote(settings))} refresh={() => void update(refreshRemote)} />
          : <p>仅通过本机入口登录的浏览器可以更改远程访问设置。</p>}
      </>}
      {error && <p className="inspector-note" role="alert">{error}</p>}
      {!status && !busy && <NierButton onClick={() => void update(getRemote)}>重试读取远程入口</NierButton>}
    </div>
  </section>
}
