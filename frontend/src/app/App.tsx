import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type TouchEvent as ReactTouchEvent } from 'react'
import './navigation.css'
import { useBooleanPreference } from './useBooleanPreference'
import { observeVisualViewport, useIsMobile } from './viewport'
import { AppIcon, type AppIconName } from './AppIcon'
import { NierButton } from './NierButton'
import { NierTitleText } from './NierTitleText'

import { ServicePanel } from '../services/ServicePanel'
import { TasksPanel } from '../tasks/TasksPanel'
import { SuitesPanel } from '../suites/SuitesPanel'
import { DocksPanel } from '../docks/DocksPanel'
import { AgentPanel, selectedHistoryAgentId } from '../agents/AgentPanel'
import { SessionReader } from '../sessions/SessionReader'
import { useMobileBack } from '../sessions/useMobileBack'
import { LaunchView, useViewer } from '../sessions/useViewer'
import { ChiefEntry } from '../agents/ChiefEntry'
import { AgentLaunchDialog } from '../agents/AgentLaunchDialog'
import { ConsoleAgentWorkspace } from '../agents/ConsoleAgentWorkspace'
import { ConsoleAgentHistory } from '../agents/ConsoleAgentHistory'
import { fetchActiveConsoleAgents, type ConsoleAgent } from '../controllers/agentController'
import { SchedulerPanel } from '../scheduler/SchedulerPanel'
import { TriggerPanel } from '../triggers/TriggerPanel'
import { ConfigPanel } from '../config/ConfigPanel'
import { createConfigSession } from '../config/DetailList'
import { EMPTY_SESSION_FEED, type SessionFeed } from '../sessions/sessionFeed'
import { ShutdownControl } from '../server/shutdown/ShutdownControl'
import { useSessionFeedSnapshot } from '../sessions/useSessionFeed'
import type { DockWatchFeed } from '../docks/dockWatch'
import { selectedReaderLocation } from '../docks/reader/readerLocation'
import type { SchedulerNavigation } from '../scheduler/navigation'


const TAB_GROUPS = [
  ['tasks', 'files', 'agent', 'viewer', 'suite', 'brick'],
  ['scheduler', 'console', 'behavior', 'trigger'],
  ['service', 'config'],
] as const
const TAB_ORDER = TAB_GROUPS.flat()
type TabKey = (typeof TAB_ORDER)[number]
const TAB_LABELS: Record<TabKey, string> = {
  tasks: 'task', files: 'dock', scheduler: 'scheduler', console: 'console', service: 'service',
  agent: 'agent', viewer: 'viewer', suite: 'suite', brick: 'brick', behavior: 'behavior', trigger: 'trigger', config: 'config',
}
const TAB_ICONS: Record<TabKey, AppIconName> = {
  tasks: 'task', files: 'dock', agent: 'agent', viewer: 'viewer', suite: 'suite', brick: 'brick',
  scheduler: 'map', console: 'console', behavior: 'behavior', trigger: 'trigger',
  service: 'service', config: 'config',
}

function groupForTab(tab: TabKey) {
  return TAB_GROUPS.findIndex((tabs: readonly TabKey[]) => tabs.includes(tab))
}

/**
 * Pi-Argonauts 主界面。
 *
 * `sessionFeed` 是注入给 `agent` 入口的数据源；不传时用空数据源（页面显示引导空态）。
 * 运行时由 `main.tsx` 注入真实 SSE 数据源；组件本身不依赖全局 `EventSource`，因此组件测试
 * 可以用假数据源直接驱动。
 */
export default function App({
  sessionFeed = EMPTY_SESSION_FEED,
  dockWatchFeed,
}: {
  sessionFeed?: SessionFeed
  dockWatchFeed?: DockWatchFeed
} = {}) {
  const [historyAgentId, setHistoryAgentId] = useState(selectedHistoryAgentId)
  const viewer = useViewer()
  const view = { viewer, onView: () => selectTab('viewer') }
  const [initialReader] = useState(selectedReaderLocation)
  const initialTab: TabKey = initialReader ? 'files' : historyAgentId !== null ? 'agent' : TAB_GROUPS[0][0]
  const [tab, setTab] = useState<TabKey>(initialTab)
  const [configSession] = useState(createConfigSession)
  const [issues, setIssues] = useState({ suite: 0, brick: 0 })
  const [consoleLaunchOpen, setConsoleLaunchOpen] = useState(false)
  const [consoleView, setConsoleView] = useState<'conversation' | 'history'>('conversation')
  const retiredConsoleRuns = useRef(new Set<string>())
  const [consoleState, setConsoleState] = useState<{ agents: ConsoleAgent[]; selectedId: string | null }>({ agents: [], selectedId: null })
  const [consoleDiscoveryError, setConsoleDiscoveryError] = useState<string>()
  const consoleActive = tab === 'console'
  const mobile = useIsMobile()
  const [drawer, setDrawer] = useState<'closed' | 'open' | 'closing'>('closed')
  const drawerOpen = mobile && drawer === 'open'
  const layout = mobile ? (drawer === 'closed' ? 'compact' : 'drawer') : 'expanded'
  const layoutToggle = useRef<HTMLButtonElement>(null)
  const group = groupForTab(tab)
  const [expanded, saveExpanded] = useBooleanPreference('navigation.expanded')
  const showAll = mobile || expanded || group !== 0
  const lastTabs = useRef<TabKey[]>([initialTab, TAB_GROUPS[1][0], TAB_GROUPS[2][0]])
  const [taskEditRequest, setTaskEditRequest] = useState<{ id: string } | null>(null)
  const [taskDetailRequest, setTaskDetailRequest] = useState<{ id: string }>()
  const [schedulerNavigationRequest, setSchedulerNavigationRequest] = useState<SchedulerNavigation>()
  const schedulerNavigationGuard = useRef<(() => boolean) | null>(null)
  const acceptedHash = useRef(window.location.hash)
  const touchStart = useRef<{ id: number; x: number; y: number; horizontal: boolean } | null>(null)
  const navigation = useRef<HTMLElement>(null)
  const navTrack = useRef<HTMLDivElement>(null)
  const navViewport = useRef<HTMLDivElement>(null)
  const schedulerTab = tab === 'scheduler' || tab === 'behavior'
  const visibleTabs: readonly TabKey[] = layout === 'compact' ? TAB_GROUPS[group] : showAll ? TAB_ORDER : TAB_GROUPS[0]
  const appLayout = useRef<HTMLDivElement>(null)
  const conversationVisible = tab === 'viewer' || (consoleActive && consoleView === 'conversation')

  const mobileViewer = mobile && tab === 'viewer'
  const [keyboard, setKeyboard] = useState(false)
  useMobileBack(mobileViewer && drawerOpen, dismissDrawer)
  useMobileBack(mobileViewer && keyboard, () => {
    appLayout.current?.querySelector<HTMLTextAreaElement>('#panel-viewer textarea:focus')?.blur()
    setKeyboard(false)
  }, true)
  useLayoutEffect(() => {
    const element = appLayout.current
    if (!conversationVisible || !element) return
    let width = window.innerWidth
    let restingHeight = window.innerHeight
    const stop = observeVisualViewport(element, 'conversation', height => {
      if (!mobileViewer) {
        if (document.activeElement?.matches('.console-composer textarea, #panel-viewer textarea')) {
          document.activeElement.scrollIntoView?.({ block: 'nearest' })
        }
        return
      }
      // WebKit pans the visual viewport. Some Android hosts resize both viewports.
      // Reset the resting size on rotation rather than treating landscape as a keyboard.
      if (width !== window.innerWidth) {
        width = window.innerWidth
        restingHeight = window.innerHeight
      }
      const focused = document.activeElement?.matches('#panel-viewer textarea')
      if (!focused) restingHeight = window.innerHeight
      setKeyboard(height < Math.max(restingHeight, window.innerHeight) * .85)
    })
    return () => {
      stop?.()
      setKeyboard(false)
    }
  }, [conversationVisible, mobileViewer])

  useLayoutEffect(() => {
    if (!mobile) setDrawer('closed')
    cancelSwipe()
  }, [mobile])

  useEffect(() => {
    if (!drawerOpen) return
    tabRefs.current[tab]?.focus({ preventScroll: true })
  }, [drawerOpen, tab])

  const restoreMenuFocus = useRef(false)
  function dismissDrawer() {
    restoreMenuFocus.current = true
    setDrawer(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'closed' : 'closing')
  }

  function focusMenu() {
    const toggle = layoutToggle.current ?? appLayout.current?.querySelector<HTMLButtonElement>('#panel-viewer [aria-controls="main-navigation"]')
    toggle?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (drawerOpen || !restoreMenuFocus.current) return
    restoreMenuFocus.current = false
    focusMenu()
  }, [drawerOpen, mobileViewer])

  function selectTab(next: TabKey, guarded = true) {
    if (next !== tab && guarded && schedulerTab && schedulerNavigationGuard.current?.() === false) return false
    lastTabs.current[groupForTab(next)] = next
    setTab(next)
    return true
  }

  useEffect(() => {
    if (!consoleActive) return
    let current = true
    void fetchActiveConsoleAgents().then(result => {
      if (!current) return
      setConsoleDiscoveryError(result.kind === 'rejected' ? result.message : result.kind === 'unreachable' ? '无法读取活动 Console Agent。' : undefined)
      if (result.kind !== 'ok') return
      setConsoleState(state => {
        const existing = new Set(state.agents.map(agent => agent.agentId))
        const additions = result.value.agents.filter(agent => !existing.has(agent.agentId) && !retiredConsoleRuns.current.has(agent.runId))
        if (additions.length === 0) return state
        return { agents: [...state.agents, ...additions], selectedId: state.selectedId ?? additions[0].agentId }
      })
    })
    return () => { current = false }
  }, [consoleActive])

  function openConsoleAgent(agent: ConsoleAgent) {
    if (retiredConsoleRuns.current.has(agent.runId)) return
    setConsoleState(current => {
      if (retiredConsoleRuns.current.has(agent.runId)) return current
      const existing = current.agents.find(item => item.agentId === agent.agentId)
      if (existing?.runId === agent.runId) {
        return current.selectedId === agent.agentId ? current : { ...current, selectedId: agent.agentId }
      }
      return {
        agents: existing ? current.agents.map(item => item === existing ? agent : item) : [...current.agents, agent],
        selectedId: agent.agentId,
      }
    })
    setConsoleView('conversation')
    selectTab('console', false)
  }

  const removeConsoleRun = useCallback((agentId: string, runId: string) => {
    retiredConsoleRuns.current.add(runId)
    setConsoleState(current => {
      const index = current.agents.findIndex(agent => agent.agentId === agentId && agent.runId === runId)
      if (index === -1) return current
      const adjacent = current.agents[index + 1] ?? current.agents[index - 1]
      return {
        agents: current.agents.filter(agent => agent.runId !== runId),
        selectedId: current.selectedId === agentId ? adjacent?.agentId ?? null : current.selectedId,
      }
    })
  }, [])

  useEffect(() => {
    const navigate = () => {
      if (window.location.hash === acceptedHash.current) return
      const agentId = selectedHistoryAgentId()
      const routeTab = agentId !== null ? 'agent' : null
      if (routeTab !== null && !selectTab(routeTab)) {
        const url = new URL(window.location.href)
        url.hash = acceptedHash.current
        window.history.replaceState(window.history.state, '', url)
        return
      }
      acceptedHash.current = window.location.hash
      setHistoryAgentId(agentId)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  })

  function cancelSwipe() {
    const track = navTrack.current
    if (touchStart.current?.horizontal && track) {
      delete track.dataset.dragging
      track.style.removeProperty('--drag-offset')
    }
    touchStart.current = null
  }

  useEffect(() => {
    const nav = navigation.current
    if (!nav || layout !== 'compact') return
    function moveSwipe(event: TouchEvent) {
      const start = touchStart.current
      const track = navTrack.current
      if (!start || !track) return
      if (event.touches.length !== 1 || event.touches[0].identifier !== start.id) { cancelSwipe(); return }
      const dx = event.touches[0].clientX - start.x
      const dy = event.touches[0].clientY - start.y
      if (!start.horizontal) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
        if (Math.abs(dx) <= Math.abs(dy) * 1.5) { cancelSwipe(); return }
        start.horizontal = true
        track.dataset.dragging = 'true'
      }
      // Claim only horizontal drags before Chrome starts a fling and consumes the next tap.
      if (event.cancelable) event.preventDefault()
      const width = navViewport.current?.clientWidth ?? 0
      const offset = Math.max(group === TAB_GROUPS.length - 1 ? 0 : -width, Math.min(group === 0 ? 0 : width, dx))
      track.style.setProperty('--drag-offset', `${offset}px`)
    }
    nav.addEventListener('touchmove', moveSwipe, { passive: false })
    return () => nav.removeEventListener('touchmove', moveSwipe)
  }, [layout, group])

  function finishSwipe(event: ReactTouchEvent<HTMLElement>) {
    const start = touchStart.current
    cancelSwipe()
    if (!start?.horizontal || layout !== 'compact' || event.touches.length !== 0 || event.changedTouches.length !== 1) return
    if (event.cancelable) event.preventDefault()
    const end = event.changedTouches[0]
    const width = navViewport.current?.clientWidth ?? 0
    if (end.identifier !== start.id || width === 0) return
    const dx = end.clientX - start.x
    if (Math.abs(dx) < width / 3) return
    const next = lastTabs.current[group - Math.sign(dx)]
    if (next) selectTab(next)
  }
  const tabRefs = useRef<Partial<Record<TabKey, HTMLButtonElement | null>>>({})
  const [confirmingShutdown, setConfirmingShutdown] = useState(false)
  const [shutdownTakeover, setShutdownTakeover] = useState(false)
  const interruptedDrawer = useRef(false)
  useLayoutEffect(() => {
    if (shutdownTakeover && drawerOpen) {
      interruptedDrawer.current = true
      setDrawer('closed')
    } else if (!shutdownTakeover && interruptedDrawer.current) {
      interruptedDrawer.current = false
      focusMenu()
    }
  }, [shutdownTakeover, drawerOpen])
  // 后端权威的关机状态与观察流健康度：与 agent 入口同一条观察流，因此同一次订阅就够。
  const { shutdown, connection } = useSessionFeedSnapshot(sessionFeed)

  function selectAdjacentTab(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement) || event.target.role !== 'tab') return
    const index = visibleTabs.indexOf(tab)
    const columns = mobile ? 1 : 2
    let nextIndex: number
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = (index + columns) % visibleTabs.length
        break
      case 'ArrowUp':
        nextIndex = (index - columns + visibleTabs.length) % visibleTabs.length
        break
      case 'ArrowRight':
      case 'ArrowLeft':
        // With two columns either direction selects the other cell in the row.
        nextIndex = mobile
          ? (index + (event.key === 'ArrowRight' ? 1 : -1) + visibleTabs.length) % visibleTabs.length
          : index % 2 === 0 ? index + 1 : index - 1
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = visibleTabs.length - 1
        break
      default:
        return
    }

    // 方向键只属于顶层入口：阻止页面滚动，并同步选中态与焦点。
    event.preventDefault()
    const next = visibleTabs[nextIndex]
    if (selectTab(next)) {
      if (mobile && next === 'viewer' && !drawerOpen) restoreMenuFocus.current = true
      else tabRefs.current[next]?.focus()
    }
  }

  return (
    <div ref={appLayout} className="app-layout" data-layout={layout} data-mobile-viewer={mobileViewer || undefined}
      data-viewer-keyboard={mobileViewer && keyboard || undefined} data-conversation={conversationVisible || undefined} data-drawer={layout === 'drawer' ? drawer : undefined}
      onKeyDown={event => { if (drawerOpen && event.key === 'Escape') dismissDrawer() }}>
      <header className="layout-header">
        <div className="layout-header-start">
          {mobile && !mobileViewer && <button type="button" ref={layoutToggle} data-action="layout" aria-label={drawerOpen ? '收起导航' : '展开导航'} aria-expanded={drawerOpen} aria-controls="main-navigation" onClick={() => drawerOpen ? dismissDrawer() : setDrawer('open')}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 5h16" /><path d="M4 12h16" /><path d="M4 19h16" /></svg>
          </button>}
          <p className="layout-brand">
            <svg aria-hidden="true" viewBox="0 0 18 24"><path d="M0 0h5v24H0z" /><path d="M7 4h5v20H7z" /><path d="M14 0h4v12h-4z" /></svg>
            <NierTitleText>Pi-Argonauts</NierTitleText>
          </p>
        </div>
        <div className="layout-light" aria-hidden="true" />
      </header>
      <div className="layout-shell">
        {layout === 'drawer' && <div className="layout-nav-backdrop" aria-hidden="true" onClick={dismissDrawer} />}
        <nav ref={navigation} id="main-navigation" className="layout-nav" aria-label="主导航" hidden={mobileViewer && layout === 'compact'} inert={drawer === 'closing'}
          onAnimationEnd={event => { if (drawer === 'closing' && event.target === event.currentTarget) setDrawer('closed') }}
          onTouchStart={(event) => { cancelSwipe(); const touch = event.touches[0]; touchStart.current = layout === 'compact' && event.touches.length === 1 ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, horizontal: false } : null }}
          onTouchCancel={cancelSwipe} onTouchEnd={finishSwipe}>
          <div className="layout-nav-viewport" ref={navViewport}>
          <div role="tablist" aria-label="Pi-Argonauts 主界面分区" onKeyDown={selectAdjacentTab} className="layout-nav-track" ref={navTrack} style={layout === 'compact' ? { transform: `translateX(calc(${-100 * group}% + var(--drag-offset, 0px)))` } : undefined}>
            {TAB_GROUPS.map((tabs, index) => (showAll || index === 0) && <div key={index} className="layout-nav-group" inert={layout === 'compact' && group !== index} aria-hidden={layout === 'compact' && group !== index ? true : undefined}>
              {tabs.map(key => {
                const count = key === 'suite' || key === 'brick' ? issues[key] : 0
                const issueLabel = count ? `配置错误 · ${count}` : undefined
                return <button key={key} type="button" role="tab" id={`tab-${key}`} className={tab === key ? 'layout-nav-item is-active' : 'layout-nav-item'} data-testid={`tab-${key}`}
                title={issueLabel} aria-description={issueLabel}
                aria-selected={tab === key} aria-controls={key === 'behavior' ? 'panel-scheduler' : `panel-${key}`} ref={(node) => { tabRefs.current[key] = node }} onClick={() => { if (selectTab(key) && drawerOpen) dismissDrawer() }}>
                <AppIcon className="layout-nav-icon" name={TAB_ICONS[key]} selected={tab === key} />
                <span>{TAB_LABELS[key]}</span>
                {count > 0 && <b className="layout-nav-issues" aria-hidden="true">{count}</b>}
              </button>
              })}
              {!mobile && index === 0 && (group === 0
                ? <button type="button" className="nav-disclosure" aria-label={expanded ? '收起更多入口' : '展开更多入口'}
                    aria-expanded={expanded} onClick={() => saveExpanded(!expanded)}>
                    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m3 4 6 5 6-5M3 9l6 5 6-5" /></svg>
                  </button>
                : <div className="nav-disclosure" aria-hidden="true" />)}
            </div>)}
          </div>
          </div>
          {layout === 'compact' && <div className="nav-pages" role="img" aria-label={`导航第 ${group + 1} 组，共 ${TAB_GROUPS.length} 组`}>
            {TAB_GROUPS.map((_, index) => <span key={index} aria-current={group === index ? 'page' : undefined} />)}
          </div>}
        </nav>
        <LaunchView value={view}>
        <main inert={drawerOpen} className={tab === 'console' && consoleView === 'conversation' ? 'panel panel--console layout-content' : (tab === 'files' || tab === 'tasks' || tab === 'service' || tab === 'config' || (tab === 'console' && consoleView === 'history')) ? 'panel panel--wide layout-content' : 'panel layout-content'}>

      <div id="panel-console" role="tabpanel" aria-labelledby="tab-console" className="tabpanel" hidden={tab !== 'console'}>
        <div className="console-page-heading">
        <button type="button" className="console-nav-return" aria-label="返回主导航" onClick={() => {
          appLayout.current?.scrollTo({ top: 0 })
          tabRefs.current.console?.focus({ preventScroll: true })
        }}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5h16M6 15l6-6 6 6M12 9v12" /></svg>
        </button>
        {consoleActive && <h1><NierTitleText>Console</NierTitleText></h1>}
        <div className="console-agent-tabs console-view-tabs" role="tablist" aria-label="Console 视图" onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 'conversation' : event.key === 'End' ? 'history'
            : consoleView === 'conversation' ? 'history' : 'conversation'
          setConsoleView(next)
          document.getElementById('console-view-' + next)?.focus()
        }}>
          {(['conversation', 'history'] as const).map(view => <button key={view} type="button" role="tab" className="dock-dialog__cancel"
            id={'console-view-' + view} aria-selected={consoleView === view} aria-controls={'console-panel-' + view}
            tabIndex={consoleView === view ? 0 : -1} onClick={() => setConsoleView(view)}>
            {view === 'conversation' ? '对话' : '历史'}
          </button>)}
        </div>
        <ChiefEntry onConsoleLaunched={openConsoleAgent} />
        {consoleView === 'conversation' && <NierButton variant="primary" className="console-launch" onClick={() => setConsoleLaunchOpen(true)}>发起 Agent</NierButton>}
        </div>
        <div id="console-panel-conversation" role="tabpanel" aria-labelledby="console-view-conversation" hidden={consoleView !== 'conversation'}>
          {consoleDiscoveryError && <p role="alert">{consoleDiscoveryError}</p>}
          <ConsoleAgentWorkspace active={tab === 'console' && consoleView === 'conversation'} agents={consoleState.agents} selectedId={consoleState.selectedId} onReleased={removeConsoleRun}
            onSelect={selectedId => setConsoleState(current => ({ ...current, selectedId }))} />
        </div>
        <div id="console-panel-history" role="tabpanel" aria-labelledby="console-view-history" hidden={consoleView !== 'history'}>
          <ConsoleAgentHistory active={tab === 'console' && consoleView === 'history'} onResume={openConsoleAgent} />
        </div>
        {consoleLaunchOpen && <AgentLaunchDialog consoleOnly useTaskDefaultDock
          onConsoleLaunched={openConsoleAgent} onClose={() => setConsoleLaunchOpen(false)} />}
      </div>

      <div
        id="panel-agent"
        role="tabpanel"
        aria-labelledby="tab-agent"
        className="tabpanel"
        data-testid="panel-agent"
        hidden={tab !== 'agent'}
      >
        <AgentPanel feed={sessionFeed} {...view} historyAgentId={historyAgentId ?? undefined} onCloseHistoryLink={() => { window.location.hash = '' }} />
      </div>

      <div id="panel-viewer" role="tabpanel" aria-labelledby="tab-viewer" className="tabpanel" hidden={tab !== 'viewer'}>
        <SessionReader feed={sessionFeed} viewer={viewer} active={tab === 'viewer'} openMenu={() => setDrawer('open')} />
      </div>

      <div
        id="panel-tasks"
        role="tabpanel"
        aria-labelledby="tab-tasks"
        className="tabpanel"
        data-testid="panel-tasks"
        hidden={tab !== 'tasks'}
      >
        <TasksPanel onConsoleLaunched={openConsoleAgent} active={tab === 'tasks'} editRequest={taskEditRequest} onEditRequestHandled={() => setTaskEditRequest(null)}
          detailRequest={taskDetailRequest}
          onNavigate={target => {
            setTaskEditRequest(null)
            setSchedulerNavigationRequest(target)
            selectTab(target.kind === 'behavior' ? 'behavior' : 'scheduler', false)
          }} />
      </div>

      <SuitesPanel active={tab === 'suite' || tab === 'brick' ? tab : null} onIssueCount={setIssues} />

      <div
        id="panel-files"
        role="tabpanel"
        aria-labelledby="tab-files"
        className="tabpanel"
        data-testid="panel-files"
        hidden={tab !== 'files'}
      >
        <DocksPanel onConsoleLaunched={openConsoleAgent} active={tab === 'files'} watchFeed={dockWatchFeed} />
      </div>

      <div
        id="panel-scheduler"
        role="tabpanel"
        aria-labelledby={tab === 'behavior' ? 'tab-behavior' : 'tab-scheduler'}
        className="tabpanel"
        data-testid="panel-scheduler"
        hidden={!schedulerTab}
      >
        <SchedulerPanel onConsoleLaunched={openConsoleAgent} active={schedulerTab} view={tab === 'behavior' ? 'behavior' : 'map'}
          navigationRequest={schedulerNavigationRequest}
          onNavigateTask={(id) => { setTaskEditRequest(null); setTaskDetailRequest({ id }); selectTab('tasks', false) }}
          onViewChange={(view) => { selectTab(view === 'behavior' ? 'behavior' : 'scheduler', false) }} navigationGuard={schedulerNavigationGuard}
          onTask={(id) => { if (selectTab('tasks')) setTaskEditRequest(id ? { id } : null) }}
          onDocks={() => { selectTab('files') }} />
      </div>

      <div id="panel-trigger" role="tabpanel" aria-labelledby="tab-trigger" className="tabpanel" hidden={tab !== 'trigger'}>
        <TriggerPanel active={tab === 'trigger'} />
      </div>

      <div id="panel-config" role="tabpanel" aria-labelledby="tab-config" className="tabpanel" tabIndex={0} hidden={tab !== 'config'}>
        {tab === 'config' && <ConfigPanel session={configSession} />}
      </div>

      <div id="panel-service" role="tabpanel" aria-labelledby="tab-service" className="tabpanel" data-testid="panel-service" hidden={tab !== 'service'}>
        {tab === 'service' && <ServicePanel disabled={shutdownTakeover} onShutdown={() => setConfirmingShutdown(true)} />}
      </div>

      {/* 关机提醒始终可见，手动入口只在 Service 显示。 */}
      <ShutdownControl
        confirming={confirmingShutdown}
        setConfirming={setConfirmingShutdown}
        shutdown={shutdown}
        connection={connection}
        onTakeoverChange={setShutdownTakeover}
      />
        </main>
        </LaunchView>
      </div>
    </div>
  )
}
