import { Activity, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useBooleanPreference } from '../app/useBooleanPreference'
import { MobileHeader } from '../app/MobileHeader'
import { ViewTabs } from '../app/ViewTabs'
import { useIsMobile } from '../app/viewport'
import { NierTitleText } from '../app/NierTitleText'
import { SessionsPanel } from '../sessions/SessionsPanel'
import type { ViewActions } from '../sessions/useViewer'
import type { SessionFeed } from '../sessions/sessionFeed'
import { ChronicleMark } from './AgentArt'
import { HistoryPanel } from './HistoryPanel'
import './agent-panel.css'

const HISTORY_HASH = '#agent/history/'

export function agentHistoryHref(agentId: string): string {
  return `${HISTORY_HASH}${encodeURIComponent(agentId)}`
}

export function selectedHistoryAgentId(): string | null {
  const { hash } = window.location
  if (!hash.startsWith(HISTORY_HASH)) return null
  try { return decodeURIComponent(hash.slice(HISTORY_HASH.length)) || null } catch { return null }
}

// Keep each directory's DOM (including its own scroll offset) after first use.
// Activity disconnects subscriptions and pending reads while the tab is hidden.
function Directory({ name, selected, active, children }: {
  name: string; selected: boolean; active: boolean; children: ReactNode
}) {
  const visible = active && selected
  const [visited, setVisited] = useState(visible)
  const lastFocus = useRef<HTMLElement | null>(null)
  if (visible && !visited) setVisited(true)
  useLayoutEffect(() => {
    if (!selected || !active) return
    // Don't interrupt arrow navigation on either tab strip.
    if (!document.activeElement?.matches('[role="tab"]:focus-visible')) {
      lastFocus.current?.focus({ preventScroll: true })
    }
  }, [selected, active])
  return <div role="tabpanel" id={`${name}-panel`} aria-labelledby={name} hidden={!selected}
    className="agent-directory" onFocus={event => { lastFocus.current = event.target }}>
    {visited && <Activity mode={visible ? 'visible' : 'hidden'}>{children}</Activity>}
  </div>
}

type AgentPanelProps = ViewActions & {
  active: boolean
  feed: SessionFeed
  historyAgentId?: string
  onCloseHistoryLink?: () => void
}

export function AgentPanel({ active, feed, historyAgentId, onCloseHistoryLink, ...view }: AgentPanelProps) {
  const [showHistory, setShowHistory] = useBooleanPreference('agent.history')
  const history = showHistory || historyAgentId !== undefined
  const mobile = useIsMobile()
  return <div className="agent-views" data-testid="agent-views">
    {mobile ? <MobileHeader title="Agent" /> : <h1 className="agent-title"><ChronicleMark /><NierTitleText>Agent</NierTitleText></h1>}
    <ViewTabs label="Agent 视图" className="agent-tabs">
      <button type="button" role="tab" id="agent-current" aria-selected={!history} tabIndex={history ? -1 : 0}
        aria-controls="agent-current-panel" onClick={() => {
          if (history) setShowHistory(false)
          if (historyAgentId !== undefined) onCloseHistoryLink?.()
        }}>当前会话</button>
      <button type="button" role="tab" id="agent-history" aria-selected={history} tabIndex={history ? 0 : -1}
        aria-controls="agent-history-panel" onClick={() => { if (!history) setShowHistory(true) }}>Agent 历史</button>
    </ViewTabs>
    <Directory name="agent-current" selected={!history} active={active}>
      <SessionsPanel feed={feed} view={view} />
    </Directory>
    <Directory name="agent-history" selected={history} active={active}>
      <HistoryPanel key={historyAgentId ?? ''} feed={feed} agentId={historyAgentId} view={view} />
    </Directory>
  </div>
}
