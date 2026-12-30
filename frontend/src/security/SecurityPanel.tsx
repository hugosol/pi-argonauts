import { useEffect, useState, type ReactNode } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { copy } from '../app/copy'
import { InspectorHeading } from '../app/InspectorHeading'
import { MobileHeader } from '../app/MobileHeader'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import {
  getCredentials, issueLink, issueToken, revoke,
  type BrowserLogin, type Credential, type LoginLink,
} from './api'
import { LogoutButton } from './LogoutButton'
import { RemoteAccess } from './RemoteAccess'
import { useSecurityAction } from './useSecurityAction'

function Timestamp({ seconds }: { seconds: number }) {
  const date = new Date(seconds * 1000)
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
}

function IssuedSecret({ label, value, onClose, children }: {
  label: string; value: string; onClose: () => void; children: ReactNode
}) {
  const [notice, setNotice] = useState('')
  return <div className="security-secret">
    {children}
    <code aria-label={label}>{value}</code>
    <div className="security-actions">
      <NierButton onClick={() => void copy(value).then(() => setNotice('已复制'), () => setNotice('复制失败，请手动复制。'))}>复制{label}</NierButton>
      <NierButton onClick={onClose}>关闭{label}</NierButton>
      <span role="status">{notice}</span>
    </div>
  </div>
}

function LoginLinks({ remote }: { remote: string | null }) {
  const [link, setLink] = useState<LoginLink & { remoteOrigin: string | null }>()
  const [expired, setExpired] = useState(false)
  const { run, busy, error } = useSecurityAction()
  useEffect(() => {
    if (!link) return
    if (link.remoteOrigin && link.remoteOrigin !== remote) {
      setLink(undefined)
      return
    }
    const timer = window.setTimeout(() => {
      setLink(undefined)
      setExpired(true)
    }, link.expiresAt * 1000 - Date.now())
    return () => window.clearTimeout(timer)
  }, [link, remote])
  function generate(forRemote: boolean) {
    setLink(undefined)
    setExpired(false)
    void run(async () => setLink({ ...await issueLink(forRemote), remoteOrigin: forRemote ? remote : null }))
  }
  return <section className="inspector-sheet" aria-labelledby="login-links">
    <h2 className="inspector-bar" id="login-links">一次性登录链接</h2>
    <div className="security-content">
      <p>为另一个浏览器授权。链接与二维码共用一次登录机会，10 分钟内有效。重新生成会使上一份未用链接失效。</p>
      <div className="security-actions">
        <NierButton disabled={busy} onClick={() => generate(false)}>生成本机登录链接</NierButton>
        {remote && <NierButton disabled={busy} onClick={() => generate(true)}>生成远程登录链接</NierButton>}
      </div>
      {error && <p className="inspector-note" role="alert">{error}</p>}
      {expired && <p role="status">一次性登录链接已过期。</p>}
      {link && <IssuedSecret label="一次性登录链接" value={link.url} onClose={() => setLink(undefined)}>
        <p role="status">请勿公开分享。仅可使用一次，截止时间：<Timestamp seconds={link.expiresAt} />。</p>
        <QRCodeSVG role="img" aria-label="一次性登录二维码" value={link.url} size={192} marginSize={4} />
      </IssuedSecret>}
    </div>
  </section>
}

function CredentialList({ credentials, currentId, pending, onRevoke }: {
  credentials: Credential[]; currentId: string; pending: boolean; onRevoke: (credential: Credential) => void
}) {
  if (!credentials.length) return <p>暂无记录。</p>
  return <ul className="security-credentials">
    {credentials.map(item => <li key={item.id}>
      <div>
        <strong>{item.label}</strong> {item.id === currentId && <b>当前登录</b>}
        <div className="security-times">
          <span>创建：<Timestamp seconds={item.createdAt} /></span>
          <span>最近使用：<Timestamp seconds={item.lastUsedAt} /></span>
        </div>
      </div>
      {item.id !== currentId && <NierButton variant="danger" disabled={pending} aria-label={`撤销 ${item.label}`}
        onClick={() => onRevoke(item)}>撤销</NierButton>}
    </li>)}
  </ul>
}

function Credentials({ currentId }: { currentId: string }) {
  const [items, setItems] = useState<Credential[]>()
  const [label, setLabel] = useState('')
  const [token, setToken] = useState('')
  const { run, busy, error } = useSecurityAction()
  async function reload(signal?: AbortSignal) {
    const result = await getCredentials(signal)
    if (!signal?.aborted) setItems(result.credentials)
  }
  useEffect(() => {
    const abort = new AbortController()
    void run(() => reload(abort.signal), abort.signal)
    return () => abort.abort()
  }, [run])
  function remove(item: Credential) {
    if (!window.confirm(`确认撤销「${item.label}」的${item.kind === 'api' ? '主界面 API Token' : '浏览器登录'}？`)) return
    void run(async () => {
      await revoke(item.id)
      if (item.kind === 'api') setToken('')
      setItems(previous => previous?.filter(entry => entry.id !== item.id))
    })
  }
  function list(kind: Credential['kind']) {
    return items && <CredentialList credentials={items.filter(item => item.kind === kind)} currentId={currentId}
      pending={busy} onRevoke={remove} />
  }
  return <>
    <section className="inspector-sheet" aria-labelledby="browser-logins">
      <h2 className="inspector-bar" id="browser-logins">浏览器登录</h2>
      <div className="security-content">
        <p>连续 400 天未使用的登录会过期。撤销浏览器登录不会撤销主界面 API Token。</p>
        <div className="security-actions">
          <NierButton disabled={busy} onClick={() => void run(() => reload())}>刷新登录与 Token</NierButton>
          <LogoutButton all />
        </div>
        {busy && !items && <p role="status">正在读取登录与 Token……</p>}
        {list('browser')}
      </div>
    </section>
    {error && <p className="inspector-note" role="alert">{error}</p>}
    <section className="inspector-sheet" aria-labelledby="api-tokens">
      <h2 className="inspector-bar" id="api-tokens">主界面 API Token</h2>
      <div className="security-content">
        <p>用于自动化程序访问业务接口，不会自动过期，不能管理安全设置。</p>
        <form className="security-actions nier-form" onSubmit={event => {
          event.preventDefault()
          void run(async () => {
            const result = await issueToken(label.trim())
            setToken(result.token)
            setLabel('')
            await reload()
          })
        }}>
          <label>Token 名称<input required maxLength={256} disabled={busy} value={label} autoComplete="off" onChange={event => setLabel(event.target.value)} /></label>
          <NierButton variant="primary" type="submit" disabled={busy || !label.trim() || !!token}>签发 API Token</NierButton>
        </form>
        {token && <IssuedSecret label="主界面 API Token" value={token} onClose={() => setToken('')}>
          <p role="status">完整 Token 仅显示这一次，请立即复制并妥善保存。</p>
        </IssuedSecret>}
        {list('api')}
      </div>
    </section>
  </>
}

export function SecurityPanel({ login }: { login: BrowserLogin }) {
  const mobile = useIsMobile()
  const [remote, setRemote] = useState<string | null>(null)
  const entry = login.local ? '本机入口' : '远程入口'
  return <div className="inspector security-panel">
    {mobile ? <><MobileHeader title="Security" /><div className="security-actions">{entry}<LogoutButton /></div></>
      : <InspectorHeading title="Security" meta={entry}><LogoutButton /></InspectorHeading>}
    <div className="security-grid">
      <div className="security-stack">
        <RemoteAccess local={login.local} onOriginChange={setRemote} />
        <LoginLinks remote={remote} />
      </div>
      <div className="security-stack"><Credentials currentId={login.id} /></div>
    </div>
  </div>
}
