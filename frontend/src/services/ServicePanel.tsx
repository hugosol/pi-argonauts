import { useCallback, useEffect, useRef, useState } from 'react'

import { NierButton } from '../app/NierButton'
import { NierTitleText } from '../app/NierTitleText'
import {
  deleteService, fetchServices, ServiceError, serviceLinks, startService, stopService, watchServices, type Service,
} from '../controllers/serviceController'
import { ServiceEditor } from './ServiceEditor'
import './service.css'

type Action = '启动' | '停止' | '删除' | '打开网页'
type Feedback =
  | { kind: 'pending'; action: Action }
  | { kind: 'success' | 'error'; message: string }
  | { kind: 'links'; urls: URL[]; blocked: boolean }

// 先在点击事件中取得新标签页，异步拿到地址后再导航。直接使用 noopener 会拿不到窗口句柄。
function reserveTab() {
  const tab = window.open('about:blank', '_blank')
  if (tab) tab.opener = null
  return tab
}

function ServiceCard({ service, disabled, reload }: {
  service: Service
  disabled: boolean
  reload: () => Promise<void>
}) {
  const [feedback, setFeedback] = useState<Feedback>()
  const [editing, setEditing] = useState(false)
  const reserved = useRef<Window | null>(null)
  const pending = feedback?.kind === 'pending'
  const locked = pending || disabled || service.busy
  const { id, name, managed } = service

  useEffect(() => () => {
    reserved.current?.close()
    reserved.current = null
  }, [])

  useEffect(() => {
    if (!service.canOpen) setFeedback(current => current?.kind === 'links' ? undefined : current)
  }, [service.canOpen])

  async function run(action: Action) {
    if (locked) return
    if (action === '停止' && !managed && !window.confirm(`“${name}”未受管理。停止命令可能影响外部启动的进程，确定执行吗？`)) return
    if (action === '删除' && !window.confirm(`确定删除服务“${name}”的配置吗？`)) return
    setFeedback({ kind: 'pending', action })
    try {
      if (action === '打开网页') {
        const multiple = service.urlMode === 'fixed' && service.urls.length > 1
        if (!multiple) reserved.current = reserveTab()
        const urls = await serviceLinks(id)
        if (service.urlMode === 'command') void reload()
        if (urls.length === 1 && reserved.current && !reserved.current.closed) {
          reserved.current.location.replace(urls[0].href)
          reserved.current = null
          setFeedback(undefined)
        } else {
          setFeedback({ kind: 'links', urls, blocked: urls.length === 1 })
        }
        return
      }
      if (action === '启动') await startService(id)
      else if (action === '停止') await stopService(id, !managed)
      else await deleteService(id)
      await reload()
      setFeedback({ kind: 'success', message: `${action}操作已完成。` })
    } catch (reason) {
      const message = reason instanceof ServiceError ? reason.message : '无法确认请求结果，请核对后再操作。'
      setFeedback({ kind: 'error', message: `${action}：${message}` })
    } finally {
      reserved.current?.close()
      reserved.current = null
    }
  }

  return <article className="nier-sheet service-card" aria-label={name} aria-busy={pending || service.busy}>
    <div className="service-summary">
      <header>
        <h2>{name}</h2>
        <span className="service-ownership" data-managed={managed}>{managed ? '管理中' : '未管理'}</span>
      </header>
      {service.description && <p>{service.description}</p>}
    </div>
    <div className="service-actions">
      <NierButton disabled={locked || managed} onClick={() => run('启动')}>启动</NierButton>
      <NierButton disabled={locked || (!managed && !service.stopCommand)} onClick={() => run('停止')}>停止</NierButton>
      {service.canOpen && <NierButton variant="primary" disabled={locked || feedback?.kind === 'links'} onClick={() => run('打开网页')}>打开网页</NierButton>}
      <NierButton variant="quiet" disabled={locked} onClick={() => { setFeedback(undefined); setEditing(true) }}>编辑</NierButton>
      <NierButton variant="danger" disabled={locked || managed} onClick={() => run('删除')}>删除</NierButton>
    </div>
    {pending && <p role="status">正在{feedback.action}…</p>}
    {!pending && service.busy && <p role="status">操作进行中…</p>}
    {!service.busy && feedback?.kind === 'success' && <p role="status">{feedback.message}</p>}
    {feedback?.kind === 'error' && <p role="alert">{feedback.message}</p>}
    {feedback?.kind === 'links' && service.canOpen && <div className="service-links" role="group" aria-label="选择网页">
      <p>{feedback.blocked ? '未能打开新标签页，请允许弹出窗口后选择地址。' : '选择要打开的网页'}</p>
      {feedback.urls.map((url, index) => <NierButton key={index} disabled={locked} onClick={() => {
        const tab = reserveTab()
        if (!tab) return setFeedback({ ...feedback, blocked: true })
        tab.location.replace(url.href)
        setFeedback(undefined)
      }}>地址 {index + 1} · {url.origin}</NierButton>)}
      <NierButton variant="quiet" onClick={() => setFeedback(undefined)}>取消</NierButton>
    </div>}
    {editing && <ServiceEditor service={service} disabled={disabled} onClose={() => setEditing(false)} onSaved={reload} />}
  </article>
}

export function ServicePanel({ disabled }: { disabled: boolean }) {
  const [services, setServices] = useState<Service[]>()
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState(false)
  const [disconnected, setDisconnected] = useState(false)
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

  return <section className="services">
    <div className="nier-toolbar">
      <h1><NierTitleText>Service</NierTitleText></h1>
      <NierButton variant="primary" disabled={disabled} onClick={() => setAdding(true)}>新增服务</NierButton>
    </div>
    {(failed || disconnected) && <div className="watch-warning" role="alert">
      {failed ? '无法读取服务列表。' : '实时更新已中断，管理状态可能已过期。'}
      <NierButton onClick={reload}>刷新列表</NierButton>
    </div>}
    {!services && !failed && <p role="status">正在读取服务列表…</p>}
    {services?.length === 0 && !failed && <div className="nier-sheet nier-empty">
      <strong>暂无服务</strong>
      <p>选择“新增服务”配置启动命令和网页地址。</p>
    </div>}
    {services?.map(service => <ServiceCard key={service.id} service={service} disabled={disabled || failed} reload={reload} />)}
    {adding && <ServiceEditor disabled={disabled} onClose={() => setAdding(false)} onSaved={reload} />}
  </section>
}
