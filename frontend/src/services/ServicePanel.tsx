import { useCallback, useEffect, useRef, useState } from 'react'

import { MobileHeader } from '../app/MobileHeader'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import { NierTitleText } from '../app/NierTitleText'
import { useToast, type ToastMessage } from '../app/Toast'
import {
  deleteService, fetchServices, ServiceError, serviceLinks, setServiceProxy, startService, stopService, watchServices, type Service,
} from '../controllers/serviceController'
import { SHUTDOWN_BUTTON_VISIBLE } from '../server/shutdown/config'
import { ServiceEditor } from './ServiceEditor'
import './service.css'

type Action = '启动' | '停止' | '删除' | '打开' | '预览网址' | '获取网址' | '修改代理'
type Links = { urls: URL[]; blocked: boolean }

function previewAddress(url: URL, dynamic: boolean) {
  // 动态登录链接的路径和片段也可能携带一次性凭据。
  const path = dynamic && url.pathname !== '/' ? '/…' : url.pathname
  const query = url.search.replace(/([?&])([^&]*)/g, (_, separator, param: string) => {
    const equals = param.indexOf('=')
    return separator + (equals > 0 ? param.slice(0, equals + 1) : '') + '***'
  })
  return url.origin + path + query + (url.hash ? '#…' : '')
}

// 先在点击事件中取得新标签页，异步拿到地址后再导航。直接使用 noopener 会拿不到窗口句柄。
function reserveTab() {
  const tab = window.open('about:blank', '_blank')
  if (tab) tab.opener = null
  return tab
}

function ServiceRow({ service, disabled, reload, setToast }: {
  service: Service
  disabled: boolean
  reload: () => Promise<void>
  setToast: (message: ToastMessage) => void
}) {
  const [pending, setPending] = useState<Action>()
  const [links, setLinks] = useState<Links>()
  const [editing, setEditing] = useState(false)
  const reserved = useRef<Window | null>(null)
  const locked = !!pending || disabled || service.busy
  const { id, name, managed, useProxy } = service
  const command = service.urlMode === 'command'
  const unavailable = locked || !service.canOpen
  const canCopy = typeof navigator.clipboard?.writeText === 'function'

  useEffect(() => () => {
    reserved.current?.close()
    reserved.current = null
  }, [])

  useEffect(() => {
    if (!service.canOpen) setLinks(undefined)
  }, [service.canOpen])

  function openAddress(url: URL) {
    const tab = reserveTab()
    if (!tab) return setLinks(current => current && { ...current, blocked: true })
    tab.location.replace(url.href)
    setLinks(undefined)
  }

  async function copyAddress(url: URL) {
    try {
      await navigator.clipboard.writeText(url.href)
      setToast({ kind: 'success', text: '已复制完整网址。' })
    } catch {
      setToast({ kind: 'error', text: '无法复制网址，请检查浏览器剪贴板权限。' })
    }
  }

  async function run(action: Action) {
    if (locked) return
    if (action === '停止' && !managed && !window.confirm(`“${name}”未托管。停止命令可能影响外部启动的进程，确定执行吗？`)) return
    if (action === '删除' && !window.confirm(`确定删除服务“${name}”的配置吗？`)) return
    setLinks(undefined)
    setPending(action)
    try {
      if (action === '打开' || action === '预览网址' || action === '获取网址') {
        const direct = action === '打开'
        if (direct) reserved.current = reserveTab()
        const urls = await serviceLinks(id)
        if (command) void reload()
        if (direct && urls.length === 1 && reserved.current && !reserved.current.closed) {
          reserved.current.location.replace(urls[0].href)
          reserved.current = null
        } else {
          setLinks({ urls, blocked: direct && urls.length === 1 })
        }
        return
      }
      if (action === '修改代理') await setServiceProxy(id, !useProxy)
      else if (action === '启动') await startService(id)
      else if (action === '停止') await stopService(id, !managed)
      else await deleteService(id)
      if (action !== '修改代理') setToast({ kind: 'success', text: `${name}：${action}操作已完成。` })
      await reload()
    } catch (reason) {
      const message = reason instanceof ServiceError ? reason.message : '无法确认请求结果，请核对后再操作。'
      setToast({ kind: 'error', text: `${name} · ${action}：${message}` })
      if (action === '修改代理') await reload()
    } finally {
      reserved.current?.close()
      reserved.current = null
      setPending(undefined)
    }
  }

  return <article className="service-row" aria-label={name} aria-busy={!!pending || service.busy}>
    <div className="service-summary">
      <h2>{name}</h2>
      {service.description && <p>{service.description}</p>}
    </div>
    <span className="service-ownership" data-managed={managed}
      title={managed ? '本次启动的进程仍在运行，不代表服务已就绪。' : '没有本次启动的存活进程，不代表服务已停止。'}>
      {managed ? '托管中' : '未托管'}
    </span>
    <div className="service-proxy">
      <span className="service-proxy-label">使用代理</span>
      {managed
        ? <span className="service-proxy-value" data-enabled={useProxy} title="托管期间不能修改代理设置">{useProxy ? '已开启' : '已关闭'}</span>
        : <button type="button" role="switch" className="service-switch" disabled={locked} aria-label={`${name} 使用代理`}
            aria-checked={useProxy} aria-busy={pending === '修改代理'} onClick={() => run('修改代理')}
            title={pending === '修改代理' ? '正在保存…' : useProxy ? '关闭代理' : '开启代理'} />}
    </div>
    <div className="service-actions">
      <div className="service-commands">
        <NierButton className="service-start" disabled={locked || managed} title={managed ? '服务已在托管中' : undefined}
          aria-busy={pending === '启动'} onClick={() => run('启动')}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 2 14 8 3 14Z" /></svg>启动
        </NierButton>
        <NierButton className="service-stop" disabled={locked || (!managed && !service.stopCommand)}
          title={!managed && !service.stopCommand ? '未托管且未配置停止命令' : undefined}
          aria-busy={pending === '停止'} onClick={() => run('停止')}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1" fill="currentColor" /></svg>停止
        </NierButton>
        {command ? <NierButton className="service-open" disabled={unavailable || !!links}
          aria-busy={pending === '获取网址'} onClick={() => run('获取网址')}>获取网址</NierButton>
          : <div className="service-open service-open-split">
            <NierButton disabled={unavailable || (links && links.urls.length > 1)}
              title={!service.canOpen ? '暂无可用网页地址' : undefined} aria-busy={pending === '打开'}
              onClick={() => links ? openAddress(links.urls[0]) : run('打开')}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9" /></svg>打开
            </NierButton>
            <NierButton disabled={unavailable} aria-label="预览网址" aria-expanded={!!links}
              title={links ? '收起网址' : '预览网址'} aria-busy={pending === '预览网址'}
              onClick={() => links ? setLinks(undefined) : run('预览网址')}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4Z" fill="currentColor" /></svg>
            </NierButton>
          </div>}
      </div>
      <NierButton variant="quiet" className="service-icon" title="编辑" aria-label="编辑" disabled={locked}
        onClick={() => { setLinks(undefined); setEditing(true) }}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 16 13-13 4 4-13 13-5 1 1-5ZM14 6l4 4" /></svg>
      </NierButton>
      <NierButton variant="quiet" className="service-icon service-delete" title="删除" aria-label="删除" disabled={locked || managed}
        aria-busy={pending === '删除'} onClick={() => run('删除')}>
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg>
      </NierButton>
    </div>
    {(pending || service.busy) && <span role="status" className="nier-title-readable">{pending ? `正在${pending}…` : '操作进行中…'}</span>}
    {links && service.canOpen && <div className="service-links" role="group" aria-label="选择网页">
      {links.blocked && <p role="alert">未能打开新标签页，请允许弹出窗口后选择地址。</p>}
      {links.urls.map((url, index) => <div key={index} className="service-link">
        <NierButton disabled={locked} onClick={() => openAddress(url)}>
          地址 {index + 1} · {previewAddress(url, service.urlMode !== 'fixed')}
        </NierButton>
        {canCopy && <NierButton variant="quiet" disabled={locked} aria-label={`复制地址 ${index + 1}`}
          title="复制完整网址" onClick={() => copyAddress(url)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="5.5" y="5.5" width="8.5" height="9" rx="1" /><path d="M10.5 3.5v-1a1 1 0 0 0-1-1H2.8a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1" />
          </svg>
        </NierButton>}
      </div>)}
      <NierButton variant="quiet" onClick={() => setLinks(undefined)}>收起</NierButton>
    </div>}
    {editing && <ServiceEditor service={service} disabled={disabled} onClose={() => setEditing(false)} onSaved={async () => {
      setToast({ kind: 'success', text: '服务配置已保存。' })
      await reload()
    }} />}
  </article>
}

function ShutdownButton({ onShutdown, disabled }: { onShutdown: () => void; disabled?: boolean }) {
  return <NierButton variant="danger" data-testid="shutdown-button" disabled={disabled} onClick={onShutdown}>
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M10 2v8M5.5 4.5a7.5 7.5 0 1 0 9 0" />
    </svg>关闭主机…
  </NierButton>
}

function HostMenu({ onShutdown }: { onShutdown: () => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function dismissOutside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <div className="service-more" ref={root} onKeyDown={event => {
    if (open && event.key === 'Escape') close()
  }} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <NierButton variant="quiet" ref={trigger} aria-label="更多操作" title="更多操作" aria-expanded={open}
      onClick={() => setOpen(!open)}>
      <svg width="22" height="6" fill="currentColor" aria-hidden="true">
        <circle cx="3" cy="3" r="2" /><circle cx="11" cy="3" r="2" /><circle cx="19" cy="3" r="2" />
      </svg>
    </NierButton>
    {open && <div className="service-host-menu nier-sheet" role="group" aria-label="主机操作">
      <span>主机操作</span>
      <ShutdownButton onShutdown={() => { close(); onShutdown() }} />
    </div>}
  </div>
}

export function ServicePanel({ disabled, onShutdown }: { disabled: boolean; onShutdown: () => void }) {
  const [services, setServices] = useState<Service[]>()
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState(false)
  const [disconnected, setDisconnected] = useState(false)
  const { toast, setToast } = useToast(true)
  const request = useRef<AbortController | null>(null)

  const reload = useCallback(async () => {
    if (request.current?.signal.aborted) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const rows = await fetchServices(controller.signal)
      if (!controller.signal.aborted) {
        setServices(rows)
        setFailed(false)
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    }
  }, [])

  useEffect(() => {
    request.current = null
    void reload()
    const close = watchServices(() => {
      setDisconnected(false)
      void reload()
    }, () => setDisconnected(true))
    return () => {
      close?.()
      request.current?.abort()
    }
  }, [reload])

  const mobile = useIsMobile()
  const add = <NierButton variant={mobile ? 'quiet' : 'primary'} disabled={disabled} onClick={() => setAdding(true)}>新增服务</NierButton>
  return <section className="services">
    {mobile ? <MobileHeader title="Service" more={<>
      {add}
      {SHUTDOWN_BUTTON_VISIBLE && <ShutdownButton disabled={disabled} onShutdown={onShutdown} />}
    </>} /> : <div className="nier-toolbar">
      <h1><NierTitleText>Service</NierTitleText></h1>
      <div className="service-toolbar-actions">
        {add}
        {SHUTDOWN_BUTTON_VISIBLE && <HostMenu onShutdown={onShutdown} />}
      </div>
    </div>}
    {(failed || disconnected) && <div className="watch-warning" role="alert">
      {failed ? '无法读取服务列表。' : '实时更新已中断，托管状态可能已过期。'}
      <NierButton onClick={reload}>刷新列表</NierButton>
    </div>}
    {!services && !failed && <p role="status">正在读取服务列表…</p>}
    {services?.length === 0 && !failed && <div className="nier-sheet nier-empty">
      <strong>暂无服务</strong>
      <p>选择“新增服务”配置启动命令和网页地址。</p>
    </div>}
    {!!services?.length && <div className="nier-sheet service-list">
      <div className="service-columns" aria-hidden="true">
        <span>服务名称</span><span>托管状态</span><span>使用代理</span><span>操作</span>
      </div>
      {services.map(service => <ServiceRow key={service.id} service={service} disabled={disabled || failed} reload={reload} setToast={setToast} />)}
    </div>}
    {adding && <ServiceEditor disabled={disabled} onClose={() => setAdding(false)} onSaved={async () => {
      setToast({ kind: 'success', text: '已新增服务。' })
      await reload()
    }} />}
    {toast}
  </section>
}
