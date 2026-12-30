import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Ellipsis, Info, Menu, Pencil, RefreshCw, X } from 'lucide-react'
import { NierButton } from '../app/NierButton'
import type { SessionTarget } from '../controllers/agentController'
import { STATE_LABELS } from './SessionsPanel'
import type { ConnectionStatus, SessionFeed, SessionView } from './sessionFeed'
import { useMobileBack } from './useMobileBack'
import { useSessionFeedSnapshot } from './useSessionFeed'
import { findSession, type Viewer } from './useViewer'
import './mobile-reader-header.css'

type Props = {
  viewer: Viewer
  feed: SessionFeed
  target: SessionTarget
  remove: (item: SessionTarget) => void
  openMenu: () => void
  refresh: () => void
  failure?: string
  openDraft: () => void
  draftOpen: boolean
}

function Status({ connection, session }: { connection: ConnectionStatus; session?: SessionView }) {
  const online = connection === 'live' && session?.online
  return <span className="mobile-reader-status" data-online={online} data-state={online ? session.state : undefined}>
    {connection !== 'live' ? '状态未知' : !online ? '离线' : session.state ? STATE_LABELS[session.state] : '同步中'}
  </span>
}

function SheetGrip() {
  const [expanded, setExpanded] = useState(false)
  const drag = useRef<{ y: number; height: number } | null>(null)
  return <NierButton variant="quiet" className="mobile-reader-grip" aria-controls="session-reader-sidebar"
    aria-label={expanded ? '切换至半屏' : '展开至全屏'} aria-expanded={expanded}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { y: event.clientY, height: event.currentTarget.closest('dialog')!.clientHeight }
    }}
    onPointerMove={event => {
      if (!event.isPrimary || !drag.current) return
      const height = drag.current.height + drag.current.y - event.clientY
      event.currentTarget.closest('dialog')!.style.setProperty('--drag-height', `${height}px`)
    }}
    onPointerCancel={event => {
      drag.current = null
      event.currentTarget.closest('dialog')!.style.removeProperty('--drag-height')
    }}
    onPointerUp={event => {
      if (!event.isPrimary || !drag.current) return
      event.currentTarget.closest('dialog')!.style.removeProperty('--drag-height')
      const distance = drag.current.y - event.clientY
      if (Math.abs(distance) < 40) return
      drag.current = null
      setExpanded(distance > 0)
    }}
    onClick={event => {
      // Pointer taps and keyboard activation toggle; a completed drag already chose its height.
      if (!event.detail || drag.current) setExpanded(!expanded)
      drag.current = null
    }}>{expanded ? '半屏' : '全屏'}</NierButton>
}

const PANELS = { sessions: '会话列表', actions: '更多操作', details: '会话详情' }

export function MobileReaderHeader({ viewer, feed, target, remove, openMenu, refresh, failure, openDraft, draftOpen }: Props) {
  const { sessions, connection } = useSessionFeedSnapshot(feed)
  const selected = findSession(sessions, target)
  const name = selected?.displayName ?? target.displayName
  const offline = connection === 'live' && !selected?.online
  const [panel, setPanel] = useState<keyof typeof PANELS | null>(null)
  const header = useRef<HTMLElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const visible = panel !== null
  const close = () => setPanel(null)
  useMobileBack(visible, close)

  useLayoutEffect(() => {
    if (!visible) return
    const element = dialog.current!
    const trigger = opener.current
    element.showModal()
    // A top-layer dialog must release the page if the keyboard or fullscreen hides the bar.
    const observer = new ResizeObserver(([entry]) => { if (!entry.contentRect.height) setPanel(null) })
    observer.observe(header.current!)
    return () => {
      observer.disconnect()
      element.close()
      trigger?.focus({ preventScroll: true })
    }
  }, [visible])

  useLayoutEffect(() => {
    if (!panel) return
    const focus = dialog.current!.querySelector<HTMLButtonElement>(panel === 'sessions' ? '[aria-current="page"]' : 'button')
    focus?.focus({ preventScroll: true })
    if (panel === 'sessions') focus?.scrollIntoView?.({ block: 'nearest' })
  }, [panel])

  return <header className="mobile-reader-header" ref={header}>
    <NierButton variant="quiet" aria-label="展开导航" aria-controls="main-navigation" onClick={openMenu}>
      <Menu size={21} aria-hidden="true" />
    </NierButton>
    <h1 aria-label={name}>
      <NierButton variant="quiet" aria-label="切换会话" aria-description={name} aria-haspopup="dialog"
        aria-expanded={panel === 'sessions'} onClick={event => { opener.current = event.currentTarget; setPanel('sessions') }}>
        <span>{name}</span><ChevronDown size={16} aria-hidden="true" />
      </NierButton>
    </h1>
    <div className="mobile-reader-state" aria-live="polite">
      <Status connection={connection} session={selected} />
      {failure && <span role="alert">刷新失败</span>}
    </div>
    <NierButton variant="quiet" aria-label="更多操作" aria-haspopup="dialog" aria-expanded={panel === 'actions'}
      onClick={event => { opener.current = event.currentTarget; setPanel('actions') }}>
      <Ellipsis size={22} aria-hidden="true" />
    </NierButton>
    {panel && <dialog ref={dialog} className="mobile-reader-dialog" data-panel={panel} aria-label={PANELS[panel]}
      onCancel={event => { event.preventDefault(); close() }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        event.preventDefault()
        close()
      }}
      onClick={event => { if (event.target === event.currentTarget) close() }}>
      {panel === 'actions' ? <div className="mobile-reader-actions">
        <NierButton variant="quiet" onClick={() => { close(); refresh() }}><RefreshCw size={17} aria-hidden="true" />刷新</NierButton>
        <NierButton variant="quiet" onClick={() => setPanel('details')}><Info size={17} aria-hidden="true" />会话详情</NierButton>
        {offline && <NierButton variant="quiet" onClick={() => { close(); openDraft() }}>
          <Pencil size={17} aria-hidden="true" />{draftOpen ? '收起草稿' : '编辑草稿'}
        </NierButton>}
        <NierButton variant="quiet" aria-label="关闭更多操作" onClick={close}><X size={17} aria-hidden="true" />关闭</NierButton>
      </div> : <div className="mobile-reader-sheet">
        <div className="mobile-reader-sheet-bar">
          <h2>{PANELS[panel]}</h2>
          {panel === 'sessions' && <SheetGrip />}
          <NierButton variant="quiet" aria-label={`关闭${PANELS[panel]}`} onClick={close}>关闭</NierButton>
        </div>
        {panel === 'sessions' ? <nav id="session-reader-sidebar" aria-label="会话列表">
          {viewer.sessions.map(item => {
            const { harness, sessionId } = item
            const session = findSession(sessions, item)
            const label = session?.displayName ?? item.displayName
            return <div className="session-reader-item" key={JSON.stringify([harness, sessionId])}>
              <NierButton variant="quiet" data-session-id={sessionId} data-harness={harness}
                aria-current={item === target ? 'page' : undefined} onClick={() => { close(); viewer.open(item) }}>
                <strong title={label}>{label}</strong>
                <code title={sessionId}>{harness.toUpperCase()} · {sessionId.slice(0, 8)}</code>
                <Status connection={connection} session={session} />
              </NierButton>
              <NierButton variant="quiet" aria-label={`移出 ${label}`} title="从 viewer 移出" onClick={() => remove(item)}>
                <X size={18} aria-hidden="true" />
              </NierButton>
            </div>
          })}
        </nav> : <dl className="mobile-reader-details">
          <dt>会话名称</dt><dd>{name}</dd>
          <dt>Harness</dt><dd>{target.harness.toUpperCase()}</dd>
          <dt>会话 ID</dt><dd><code>{target.sessionId}</code></dd>
          <dt>连接</dt><dd>{connection !== 'live' ? '状态连接已中断' : offline ? '未接入' : '已接入'}</dd>
          <dt>运行状态</dt><dd><Status connection={connection} session={selected} /></dd>
          {failure && <><dt>刷新失败</dt><dd>{failure}</dd></>}
        </dl>}
      </div>}
    </dialog>}
  </header>
}
