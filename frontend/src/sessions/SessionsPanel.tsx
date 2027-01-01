import { useId, useState } from 'react'
import { ChevronDown, CircleDashed, Hourglass, Mail, MessageSquareWarning, Moon } from 'lucide-react'

import { TitleFlourish } from '../agents/AgentArt'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import { focusSession } from '../controllers/agentController'
import { dockDisplayName } from '../docks/dockDisplay'
import { HostFlag } from '../suites/SuiteUnit'
import { SessionCrest } from './SessionCrest'
import { MonitoringBar, MonitorControl, useMonitoring, type Monitoring } from './SessionMonitoring'
import type { SessionState, SessionFeed, SessionView } from './sessionFeed'
import { groupSessions, type SessionGroup } from './sessionOrdering'
import { useSessionFeedSnapshot } from './useSessionFeed'
import { ViewButton, type ViewActions } from './useViewer'

export const STATE_LABELS: Record<SessionState, string> = {
  idle: '空闲',
  working: '工作中',
  'awaiting-input': '等待用户输入',
}

const stateMarks = { idle: Moon, working: Hourglass, 'awaiting-input': MessageSquareWarning }
const groups = [
  { id: 'waiting', label: '等待用户输入' },
  { id: 'online', label: '其他在线会话' },
  { id: 'offline', label: '离线' },
] as const

function SessionStatus({ session: { state, online } }: { session: SessionView }) {
  const Mark = !online ? Mail : state ? stateMarks[state] : CircleDashed
  return <div className="session-state">
    <Mark size={16} aria-hidden="true" />
    {online ? <span data-testid="session-state" data-reported="current">
      {state ? STATE_LABELS[state] : '状态同步中…'}
    </span> : <>
      <span data-testid="offline-tag">已离线</span>
      {state && <small>
        <span data-testid="last-reported-tag">最后上报</span>：
        <span data-testid="session-state" data-reported="last-reported">{STATE_LABELS[state]}</span>
      </small>}
    </>}
  </div>
}

function SessionDetails({ session, id }: { session: SessionView; id: string }) {
  const { cwd, sessionId, roundSequence, deliverable, model } = session
  return <dl id={id} className="session-details">
    <div><dt>工作目录</dt><dd><code data-testid="session-cwd">{cwd}</code></dd></div>
    <div><dt>原生会话 ID</dt><dd><code data-testid="session-native-id">{sessionId}</code></dd></div>
    <div><dt>轮次</dt><dd>{roundSequence ?? '—'}</dd></div>
    <div><dt>输入</dt><dd>{deliverable === undefined ? '未知' : deliverable ? '可投递' : '当前不可投递'}</dd></div>
    {model?.trim() && <div><dt>模型</dt><dd data-testid="session-model">{model}</dd></div>}
  </dl>
}

function TerminalMark({ action }: { action: boolean }) {
  return <svg width={action ? 32 : 18} height="18" aria-hidden="true" viewBox={`0 0 ${action ? 32 : 18} 18`}
    stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" fill="none">
    <rect x="1" y="2.5" width="16" height="13" rx="2" />
    <path d="m4.5 6.5 2.5 2.5-2.5 2.5m5 0h4" />
    {action && <path d="M22 13l8-8m-7 0h7v7" />}
  </svg>
}

type LocateResult = { key: string; name: string; focusId: string } & (
  | { kind: 'pending' | 'located' }
  | { kind: 'error'; message: string }
)

type RowProps = {
  session: SessionView
  view: ViewActions
  mobile: boolean
  collapsed: boolean
  waiting: boolean
  monitoring: Monitoring
  locate?: () => void
  locating: boolean
  result: LocateResult | null
}

function SessionRow({ session, view, mobile, collapsed, waiting, monitoring, locate, locating, result }: RowProps) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  if (collapsed) return null

  const { harness, displayName, sessionId, online, model, cwd, herdrTabTitle, focusId } = session
  const sharedTitle = displayName === herdrTabTitle
  const canLocate = locate && online && harness && focusId && herdrTabTitle
  const mark = !herdrTabTitle ? null : canLocate ? <NierButton variant="quiet" className="session-locate" data-testid="session-focus"
    aria-label={`定位服务主机上的 Herdr Tab：${herdrTabTitle}`} title="定位服务主机上的 Herdr Tab"
    aria-busy={result?.kind === 'pending'} aria-disabled={locating} onClick={locating ? undefined : locate}>
    <TerminalMark action />
    {result?.kind === 'pending' ? <span>正在定位…</span> : mobile && <span>定位服务主机上的 Herdr</span>}
  </NierButton> : <span className="session-terminal" role="img" aria-label="Herdr Tab" title="Herdr Tab">
    <TerminalMark action={false} />
  </span>

  return <article className="session-row" data-testid="session-card" data-session-id={sessionId}
    data-harness={harness} data-keepalive={online ? 'online' : 'offline'} data-state={session.state ?? 'unknown'}
    data-waiting={waiting || undefined}>
    <div className="session-overview">
      <div className="session-title">
        <NierButton variant="quiet" className="session-toggle" data-testid="session-details-toggle"
          aria-label={`会话详情：${displayName}`} aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
          onClick={() => setExpanded(!expanded)}>
          <strong className="entry-title" data-testid="session-name"><TitleFlourish />{displayName}</strong>
          <span className="session-chevron"><ChevronDown size={18} aria-hidden="true" /></span>
        </NierButton>
        {sharedTitle && mark}
      </div>
      {herdrTabTitle && !sharedTitle && <div className="session-tab">
        {mark}
        <span>{herdrTabTitle}</span>
      </div>}
      <div className="session-context">
        <span className="session-host" data-testid="session-harness">
          {harness && <HostFlag host={harness} />}{harness ?? '未知'}
        </span>
        <span title={cwd}>{mobile ? dockDisplayName(cwd) : cwd}</span>
        {!mobile && model?.trim() && <span>{model}</span>}
      </div>
      <SessionStatus session={session} />
      {harness && <div className="session-view"><ViewButton view={view} target={{ harness, sessionId, displayName }} /></div>}
    </div>
    {session.deliverable === false && <p className="session-warning">
      输入：<span>不可投递</span>{online && '（未提供输入接收能力）'}
    </p>}
    {session.initialInputWarning && <p className="session-warning" role="status">{session.initialInputWarning}</p>}
    {session.hostControlWarning && <p className="session-warning" role="status">{session.hostControlWarning}</p>}
    {result?.kind === 'error' && <p className="session-warning" role="alert">{result.message}</p>}
    {result?.kind === 'located' && canLocate && result.focusId === focusId &&
      <p className="session-located" role="status">已定位服务主机上的 Herdr Tab。</p>}
    {expanded && <SessionDetails id={detailsId} session={session} />}
    <MonitorControl monitoring={monitoring} session={session} expanded={expanded} />
  </article>
}

export function SessionsPanel({ feed, view }: { feed: SessionFeed; view: ViewActions }) {
  const snapshot = useSessionFeedSnapshot(feed)
  const mobile = useIsMobile()
  const [collapsed, setCollapsed] = useState<Record<SessionGroup, boolean>>({ waiting: false, online: false, offline: false })
  const [result, setResult] = useState<LocateResult | null>(null)
  const monitoring = useMonitoring(snapshot)
  const byGroup = groupSessions(snapshot.sessions)

  async function locate(session: SessionView, key: string) {
    const { harness, sessionId, focusId, displayName } = session
    if (!harness || !focusId) return
    const target = { key, name: displayName, focusId }
    setResult({ ...target, kind: 'pending' })
    try {
      await focusSession({ harness, sessionId, focusId })
      setResult({ ...target, kind: 'located' })
    } catch (error) {
      setResult({ ...target, kind: 'error', message: error instanceof Error ? error.message : '无法定位服务主机上的 Herdr Tab。' })
    }
  }

  // 栏头和登记是同级的有键节点；跨组时保留原生会话的详情和正在操作的控件。
  const rows = []
  let resultVisible = false
  for (const { id, label } of groups) {
    const sessions = byGroup[id]
    if (!sessions.length) continue
    rows.push(<h2 key={id} className="session-heading" data-testid={`${id}-group`} data-group={id}>
      <NierButton variant="quiet" aria-expanded={!collapsed[id]} data-testid={`${id}-group-heading`}
        onClick={() => setCollapsed({ ...collapsed, [id]: !collapsed[id] })}>
        <SessionCrest group={id} mobile={mobile} />
        <span aria-live={id === 'waiting' ? 'polite' : undefined} aria-atomic="true">
          {label} <span className="session-count">{String(sessions.length).padStart(2, '0')}</span>
        </span>
        <ChevronDown size={16} aria-hidden="true" />
        <span className="session-rule" aria-hidden="true" />
      </NierButton>
    </h2>)
    for (const session of sessions) {
      const key = JSON.stringify([session.harness, session.sessionId])
      const ownResult = result?.key === key && result.focusId === session.focusId ? result : null
      if (ownResult && !collapsed[id]) resultVisible = true
      rows.push(<SessionRow key={key} session={session} view={view} mobile={mobile} collapsed={collapsed[id]}
        waiting={id === 'waiting'} monitoring={monitoring}
        locate={snapshot.connection === 'live' && session.focusId ? () => void locate(session, key) : undefined}
        locating={result?.kind === 'pending'} result={ownResult} />)
    }
  }

  return <div className="session-board" data-testid="session-board">
    {snapshot.connection === 'interrupted' && <div className="session-stale" role="status" data-testid="connection-banner">
      <strong>与 Pi-Argonauts 的连接已中断</strong>
      <span>最后收到的会话快照可能已经过期，连接恢复后将自动更新。</span>
    </div>}
    <MonitoringBar monitoring={monitoring} />
    {!resultVisible && result?.kind === 'error' && <p className="session-warning" role="alert">{result.name}：{result.message}</p>}
    {rows}
    {!rows.length && snapshot.connection === 'live' && <div className="nier-empty" data-testid="sessions-empty">
      <strong>面板已就绪，尚无会话接入</strong>
      <p>在 Pi 或 OMP 中执行 <code>/connect-argo</code> 后，会话会出现在这里。</p>
    </div>}
  </div>
}
