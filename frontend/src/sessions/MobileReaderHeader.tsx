import { useState, type ReactNode } from 'react'
import { Info, Pencil, RefreshCw, X } from 'lucide-react'
import { MobileHeader } from '../app/MobileHeader'
import { MobileSheet } from '../app/MobileSheet'
import { HostFlag } from '../suites/SuiteUnit'
import { NierButton } from '../app/NierButton'
import type { SessionTarget } from '../controllers/agentController'
import { STATE_LABELS } from './SessionsPanel'
import type { ConnectionStatus, SessionFeed, SessionView } from './sessionFeed'
import { useSessionFeedSnapshot } from './useSessionFeed'
import { findSession, type Viewer } from './useViewer'
import './mobile-reader-header.css'

type Props = {
  viewer: Viewer
  feed: SessionFeed
  target: SessionTarget
  remove: (item: SessionTarget) => void
  refresh: () => void
  contextMeter: ReactNode
  failure?: string
  openDraft: () => void
  draftOpen: boolean
}

function Status({ connection, session }: { connection: ConnectionStatus; session?: SessionView }) {
  const online = connection === 'live' && session?.online
  return <span className="mobile-reader-status" data-online={online} data-state={online ? session.state : undefined}>
    {connection !== 'live' ? '连接中断' : !online ? '离线' : session.state ? STATE_LABELS[session.state] : '同步中'}
  </span>
}

export function MobileReaderHeader({ viewer, feed, target, remove, contextMeter, refresh, failure, openDraft, draftOpen }: Props) {
  const { sessions, connection } = useSessionFeedSnapshot(feed)
  const selected = findSession(sessions, target)
  const name = selected?.displayName ?? target.displayName
  const offline = connection === 'live' && !selected?.online
  const [panel, setPanel] = useState<'sessions' | 'details' | null>(null)
  const close = () => setPanel(null)

  return <>
    <MobileHeader title={name} switcher={{ label: '切换会话', expanded: panel === 'sessions', onClick: () => setPanel('sessions') }}
      primary={<div className="mobile-reader-state">
        {contextMeter}
        <div aria-live="polite">
          <Status connection={connection} session={selected} />
          {failure && <span role="alert">刷新失败</span>}
        </div>
      </div>}
      more={<>
        <NierButton variant="quiet" onClick={refresh}><RefreshCw size={17} aria-hidden="true" />刷新</NierButton>
        <NierButton variant="quiet" onClick={() => setPanel('details')}><Info size={17} aria-hidden="true" />会话详情</NierButton>
        {offline && <NierButton variant="quiet" onClick={openDraft}>
          <Pencil size={17} aria-hidden="true" />{draftOpen ? '收起草稿' : '编辑草稿'}
        </NierButton>}
      </>} />
    {panel === 'sessions' && <MobileSheet title="会话列表" className="mobile-reader-sheet" storageKey="viewer.sheet-expanded" onClose={close}
      toolbar={<h2>
        <svg aria-hidden="true" width="30" height="18" viewBox="0 0 15 9" fill="currentColor" shapeRendering="crispEdges">
          <path d="M0 4h2V3h2V2h2V1h3v1h2v1h2v1h2v1h-2v1h-2v1H9v1H6V7H4V6H2V5H0ZM2 4v1h2v1h2v1h3V6h2V5h2V4h-2V3H9V2H6v1H4v1Z" fillRule="evenodd" />
          <path d="M7 3h1v1h1v1H8v1H7V5H6V4h1Z" />
        </svg>
        会话列表
      </h2>}>
      <nav id="session-reader-sidebar" aria-label="会话列表">
        {viewer.sessions.map(item => {
          const { harness, sessionId } = item
          const session = findSession(sessions, item)
          const label = session?.displayName ?? item.displayName
          return <div className="session-reader-item" key={JSON.stringify([harness, sessionId])}>
            <NierButton variant="quiet" data-session-id={sessionId} data-harness={harness}
              aria-current={item === target ? 'page' : undefined} onClick={() => { close(); viewer.select(item) }}>
              <strong title={label}>{label}</strong>
              <code title={sessionId}><HostFlag host={harness} />{harness.toUpperCase()} · {sessionId.slice(0, 8)}</code>
              <Status connection={connection} session={session} />
            </NierButton>
            <NierButton variant="quiet" aria-label={`移出 ${label}`} title="从 viewer 移出" onClick={() => remove(item)}>
              <X size={18} aria-hidden="true" />
            </NierButton>
          </div>
        })}
      </nav>
    </MobileSheet>}
    {panel === 'details' && <MobileSheet title="会话详情" onClose={close}>
      <dl className="mobile-reader-details">
        <dt>会话名称</dt><dd>{name}</dd>
        <dt>Harness</dt><dd>{target.harness.toUpperCase()}</dd>
        <dt>会话 ID</dt><dd><code>{target.sessionId}</code></dd>
        <dt>连接</dt><dd>{connection !== 'live' ? '状态连接已中断' : offline ? '未接入' : '已接入'}</dd>
        <dt>运行状态</dt><dd><Status connection={connection} session={selected} /></dd>
        {failure && <><dt>刷新失败</dt><dd>{failure}</dd></>}
      </dl>
    </MobileSheet>}
  </>
}
