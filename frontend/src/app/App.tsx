import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Menu } from 'lucide-react'
import { MobileHeader, MobileHeaderSlot } from './MobileHeader'
import { ViewTabs } from './ViewTabs'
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
import { useMobileBack } from './useMobileBack'
import { LaunchView, useViewer, type ViewActions } from '../sessions/useViewer'
import { useToast } from './Toast'
import { ChiefEntry } from '../agents/ChiefEntry'
import { AgentLaunchDialog } from '../agents/AgentLaunchDialog'
import { ConsoleAgentWorkspace } from '../agents/ConsoleAgentWorkspace'
import { ConsoleAgentHistory } from '../agents/ConsoleAgentHistory'
import { fetchActiveConsoleAgents, type ConsoleAgent } from '../controllers/agentController'
import { SchedulerPanel } from '../scheduler/SchedulerPanel'
import { TriggerPanel } from '../triggers/TriggerPanel'
import { SecurityPanel } from '../security/SecurityPanel'
import { LoginPanel } from '../login/LoginPanel'
import { OpenModelLogin } from '../agents/ModelLoginRecovery'
import type { BrowserLogin } from '../security/api'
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
  ['service', 'config', 'security', 'login'],
] as const
const TAB_ORDER = TAB_GROUPS.flat()
type TabKey = (typeof TAB_ORDER)[number]
const TAB_LABELS: Record<TabKey, string> = {
  tasks: 'task', files: 'dock', scheduler: 'scheduler', console: 'console', service: 'service',
  agent: 'agent', viewer: 'viewer', suite: 'suite', brick: 'brick', behavior: 'behavior', trigger: 'trigger', config: 'config', security: 'security', login: 'login',
}
const TAB_ICONS: Record<TabKey, AppIconName> = {
  tasks: 'crossedSwords', files: 'dock', agent: 'agent', viewer: 'viewer', suite: 'suite', brick: 'brick',
  scheduler: 'map', console: 'console', behavior: 'behavior', trigger: 'trigger',
  service: 'service', config: 'config', security: 'security', login: 'login',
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
  login,
}: {
  login?: BrowserLogin
  sessionFeed?: SessionFeed
  dockWatchFeed?: DockWatchFeed
} = {}) {
  const [historyAgentId, setHistoryAgentId] = useState(selectedHistoryAgentId)
  const viewer = useViewer(sessionFeed)
  const hasViewer = viewer.sessions.length > 0
  const viewRequest = useRef(0)
  const { toast, setToast } = useToast(true)
  const view: ViewActions = {
    sessions: viewer.sessions,
    async onView(target, mode = 'foreground') {
      const foreground = mode === 'foreground'
      const request = foreground ? ++viewRequest.current : viewRequest.current
      if (foreground) setToast(null)
      const item = await viewer.add(target)
      if (request !== viewRequest.current) return
      if (!item) {
        setToast({ kind: 'error', text: `无法将 ${target.displayName} 加入 viewer，请检查连接后重试。` })
      } else if (foreground && selectTab('viewer')) {
        viewer.select(item)
      }
    },
  }
  const [initialReader] = useState(selectedReaderLocation)
  const [tab, setTab] = useState<TabKey>(() => {
    if (initialReader) return 'files'
    if (historyAgentId !== null) return 'agent'
    return hasViewer ? 'viewer' : 'tasks'
  })
  const [loginProvider, setLoginProvider] = useState<string>()
  if (tab === 'viewer' && !hasViewer) setTab('agent')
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
  const layout = mobile ? (drawer === 'closed' ? 'mobile' : 'drawer') : 'expanded'
  const layoutToggle = useRef<HTMLButtonElement>(null)
  const group = groupForTab(tab)
  const [expanded, saveExpanded] = useBooleanPreference('navigation.expanded')
  const showAll = mobile || expanded || group !== 0
  const [header, setHeader] = useState<HTMLDivElement | null>(null)
  function page(active: boolean, content: ReactNode) {
    return <MobileHeaderSlot value={active ? header : null}>{content}</MobileHeaderSlot>
  }
  const [taskEditRequest, setTaskEditRequest] = useState<{ id: string } | null>(null)
  const [taskDetailRequest, setTaskDetailRequest] = useState<{ id: string }>()
  const [schedulerNavigationRequest, setSchedulerNavigationRequest] = useState<SchedulerNavigation>()
  const schedulerNavigationGuard = useRef<(() => boolean) | null>(null)
  const acceptedHash = useRef(window.location.hash)
  const schedulerTab = tab === 'scheduler' || tab === 'behavior'
  const appLayout = useRef<HTMLDivElement>(null)
  const conversationVisible = tab === 'viewer' || (consoleActive && consoleView === 'conversation')

  const mobileConversation = mobile && conversationVisible
  const [keyboard, setKeyboard] = useState(false)
  useMobileBack(drawerOpen, dismissDrawer)
  useMobileBack(mobileConversation && keyboard, () => {
    appLayout.current?.querySelector<HTMLTextAreaElement>('#panel-viewer textarea:focus, .console-composer textarea:focus')?.blur()
    setKeyboard(false)
  }, true)
  useLayoutEffect(() => {
    const element = appLayout.current
    if (!conversationVisible || !element) return
    let width = window.innerWidth
    let restingHeight = window.innerHeight
    const stop = observeVisualViewport(element, 'conversation', height => {
      if (!mobileConversation) {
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
      const focused = document.activeElement?.matches('#panel-viewer textarea, .console-composer textarea')
      if (!focused) restingHeight = window.innerHeight
      setKeyboard(height < Math.max(restingHeight, window.innerHeight) * .85)
    })
    return () => {
      stop?.()
      setKeyboard(false)
    }
  }, [conversationVisible, mobileConversation, tab])

  useLayoutEffect(() => {
    if (!mobile) setDrawer('closed')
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
    layoutToggle.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (drawerOpen || !restoreMenuFocus.current) return
    restoreMenuFocus.current = false
    focusMenu()
  }, [drawerOpen])

  function selectTab(next: TabKey, guarded = true) {
    if (next !== tab && guarded && schedulerTab && schedulerNavigationGuard.current?.() === false) return false
    if (next !== 'login') setLoginProvider(undefined)
    if (next !== tab) viewRequest.current++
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

  function openModelLogin(provider?: string) {
    if (!selectTab('login')) return false
    setLoginProvider(provider)
    return true
  }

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
    const slots: readonly TabKey[] = showAll ? TAB_ORDER : TAB_GROUPS[0]
    const index = slots.indexOf(tab)
    const horizontal = event.key === 'ArrowRight' || event.key === 'ArrowLeft'
    let next: TabKey
    if (event.key === 'Home') next = slots[0]
    else if (event.key === 'End') next = slots[slots.length - 1]
    else if (horizontal && !mobile) {
      next = slots[index % 2 === 0 ? index + 1 : index - 1]
    } else if (horizontal || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const step = mobile ? 1 : 2
      const first = index % step
      const last = index + Math.floor((slots.length - 1 - index) / step) * step
      const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight'
      let cursor = index
      do {
        if (forward) cursor = cursor === last ? first : cursor + step
        else cursor = cursor === first ? last : cursor - step
      } while (!tabRefs.current[slots[cursor]])
      next = slots[cursor]
    } else return

    event.preventDefault()
    const button = tabRefs.current[next]
    if (button && selectTab(next)) button.focus()
  }

  return (
    <div ref={appLayout} className="app-layout" data-layout={layout}
      data-conversation-keyboard={mobileConversation && keyboard || undefined} data-conversation={conversationVisible || undefined} data-drawer={layout === 'drawer' ? drawer : undefined}
      onKeyDown={event => { if (drawerOpen && event.key === 'Escape') dismissDrawer() }}>
      {mobile ? <header className="mobile-header">
        <NierButton ref={layoutToggle} variant="quiet" className="mobile-header-icon" data-action="layout"
          aria-label={drawerOpen ? '收起导航' : '展开导航'} aria-expanded={drawerOpen} aria-controls="main-navigation"
          onClick={() => drawerOpen ? dismissDrawer() : setDrawer('open')}>
          <Menu size={21} aria-hidden="true" />
        </NierButton>
        <div className="mobile-header-slot" ref={setHeader} inert={drawerOpen}>
          <span className="mobile-header-fallback">{TAB_LABELS[tab]}</span>
        </div>
      </header> : <header className="layout-header">
        <div className="layout-header-start">
          <p className="layout-brand">
            <svg aria-hidden="true" viewBox="0 0 18 24"><path d="M0 0h5v24H0z" /><path d="M7 4h5v20H7z" /><path d="M14 0h4v12h-4z" /></svg>
            <NierTitleText>Pi-Argonauts</NierTitleText>
          </p>
        </div>
        <div className="layout-light" aria-hidden="true" />
      </header>}
      <div className="layout-shell">
        {layout === 'drawer' && <div className="layout-nav-backdrop" aria-hidden="true" onClick={dismissDrawer} />}
        <nav id="main-navigation" className="layout-nav" aria-label="主导航" hidden={layout === 'mobile'} inert={drawer === 'closing'}
          onAnimationEnd={event => { if (drawer === 'closing' && event.target === event.currentTarget) setDrawer('closed') }}>
          <div role="tablist" aria-label="Pi-Argonauts 主界面分区" onKeyDown={selectAdjacentTab}>
            {TAB_GROUPS.map((tabs, index) => (showAll || index === 0) && <div key={index} className="layout-nav-group">
              {tabs.map(key => {
                if (key === 'viewer' && !hasViewer) return mobile ? null : <div key={key} aria-hidden="true" />
                const count = key === 'suite' || key === 'brick' ? issues[key] : 0
                const issueLabel = count ? `配置错误 · ${count}` : undefined
                return <button key={key} type="button" role="tab" id={`tab-${key}`} className={tab === key ? 'layout-nav-item is-active' : 'layout-nav-item'} data-testid={`tab-${key}`}
                title={issueLabel} aria-description={issueLabel}
                aria-selected={tab === key} aria-controls={key === 'behavior' ? 'panel-scheduler' : `panel-${key}`} ref={(node) => { tabRefs.current[key] = node }} onClick={() => { if (selectTab(key) && drawerOpen) dismissDrawer() }}>
                <AppIcon className="layout-nav-icon" name={key === 'brick' && !mobile ? 'brickCard' : TAB_ICONS[key]} selected={tab === key} />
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

        </nav>
        <LaunchView value={view}>
        <OpenModelLogin value={openModelLogin}>
        <main inert={drawerOpen} className={tab === 'console' && consoleView === 'conversation' ? 'panel panel--console layout-content' : (tab === 'files' || tab === 'tasks' || tab === 'service' || tab === 'config' || (tab === 'console' && consoleView === 'history')) ? 'panel panel--wide layout-content' : 'panel layout-content'}>

      <div id="panel-console" role="tabpanel" aria-labelledby="tab-console" className="tabpanel" hidden={tab !== 'console'}>
        <div className="console-page-heading">
        {!mobile && consoleActive && <h1><NierTitleText>Console</NierTitleText></h1>}
        {mobile && consoleView === 'history' && page(consoleActive, <MobileHeader title="Console" primary={<ChiefEntry onConsoleLaunched={openConsoleAgent} />} />)}
        <ViewTabs className="console-agent-tabs console-view-tabs" label="Console 视图">
          {(['conversation', 'history'] as const).map(view => <button key={view} type="button" role="tab" className="dock-dialog__cancel"
            id={'console-view-' + view} aria-selected={consoleView === view} aria-controls={'console-panel-' + view}
            tabIndex={consoleView === view ? 0 : -1} onClick={() => setConsoleView(view)}>
            {view === 'conversation' ? '对话' : '历史'}
          </button>)}
        </ViewTabs>
        {!mobile && <ChiefEntry onConsoleLaunched={openConsoleAgent} />}
        {!mobile && consoleView === 'conversation' && <NierButton variant="primary" className="console-launch" onClick={() => setConsoleLaunchOpen(true)}>发起 Agent</NierButton>}
        </div>
        <div id="console-panel-conversation" role="tabpanel" aria-labelledby="console-view-conversation" hidden={consoleView !== 'conversation'}>
          {consoleDiscoveryError && <p role="alert">{consoleDiscoveryError}</p>}
          {page(consoleActive && consoleView === 'conversation', <ConsoleAgentWorkspace active={consoleActive && consoleView === 'conversation'}
            agents={consoleState.agents} selectedId={consoleState.selectedId} onReleased={removeConsoleRun}
            mobileChief={mobile ? <ChiefEntry onConsoleLaunched={openConsoleAgent} /> : undefined} onLaunch={() => setConsoleLaunchOpen(true)}
            onSelect={selectedId => setConsoleState(current => ({ ...current, selectedId }))} />)}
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
        {page(tab === 'agent', <AgentPanel active={tab === 'agent'} feed={sessionFeed} {...view} historyAgentId={historyAgentId ?? undefined} onCloseHistoryLink={() => { window.location.hash = '' }} />)}
      </div>

      {hasViewer && <div id="panel-viewer" role="tabpanel" aria-labelledby="tab-viewer" className="tabpanel" hidden={tab !== 'viewer'}>
        {page(tab === 'viewer', <SessionReader feed={sessionFeed} viewer={viewer} active={tab === 'viewer'} />)}
      </div>}

      <div
        id="panel-tasks"
        role="tabpanel"
        aria-labelledby="tab-tasks"
        className="tabpanel"
        data-testid="panel-tasks"
        hidden={tab !== 'tasks'}
      >
        {page(tab === 'tasks', <TasksPanel onConsoleLaunched={openConsoleAgent} active={tab === 'tasks'} editRequest={taskEditRequest} onEditRequestHandled={() => setTaskEditRequest(null)}
          detailRequest={taskDetailRequest}
          onNavigate={target => {
            setTaskEditRequest(null)
            setSchedulerNavigationRequest(target)
            selectTab(target.kind === 'behavior' ? 'behavior' : 'scheduler', false)
          }} />)}
      </div>

      {page(tab === 'suite' || tab === 'brick', <SuitesPanel active={tab === 'suite' || tab === 'brick' ? tab : null} onIssueCount={setIssues} />)}

      <div
        id="panel-files"
        role="tabpanel"
        aria-labelledby="tab-files"
        className="tabpanel"
        data-testid="panel-files"
        hidden={tab !== 'files'}
      >
        {page(tab === 'files', <DocksPanel onConsoleLaunched={openConsoleAgent} active={tab === 'files'} watchFeed={dockWatchFeed} />)}
      </div>

      <div
        id="panel-scheduler"
        role="tabpanel"
        aria-labelledby={tab === 'behavior' ? 'tab-behavior' : 'tab-scheduler'}
        className="tabpanel"
        data-testid="panel-scheduler"
        hidden={!schedulerTab}
      >
        {page(schedulerTab, <SchedulerPanel onConsoleLaunched={openConsoleAgent} active={schedulerTab} view={tab === 'behavior' ? 'behavior' : 'map'}
          navigationRequest={schedulerNavigationRequest}
          onNavigateTask={(id) => { setTaskEditRequest(null); setTaskDetailRequest({ id }); selectTab('tasks', false) }}
          onViewChange={(view) => { selectTab(view === 'behavior' ? 'behavior' : 'scheduler', false) }} navigationGuard={schedulerNavigationGuard}
          onTask={(id) => { if (selectTab('tasks')) setTaskEditRequest(id ? { id } : null) }}
          onDocks={() => { selectTab('files') }} />)}
      </div>

      <div id="panel-trigger" role="tabpanel" aria-labelledby="tab-trigger" className="tabpanel" hidden={tab !== 'trigger'}>
        {page(tab === 'trigger', <TriggerPanel active={tab === 'trigger'} />)}
      </div>

      <div id="panel-security" role="tabpanel" aria-labelledby="tab-security" className="tabpanel" hidden={tab !== 'security'}>
        {tab === 'security' && login && page(true, <SecurityPanel login={login} />)}
      </div>

      <div id="panel-login" role="tabpanel" aria-labelledby="tab-login" className="tabpanel" hidden={tab !== 'login'}>
        {tab === 'login' && page(true, <LoginPanel initialProvider={loginProvider} />)}
      </div>

      <div id="panel-config" role="tabpanel" aria-labelledby="tab-config" className="tabpanel" tabIndex={0} hidden={tab !== 'config'}>
        {tab === 'config' && page(true, <ConfigPanel session={configSession} />)}
      </div>

      <div id="panel-service" role="tabpanel" aria-labelledby="tab-service" className="tabpanel" data-testid="panel-service" hidden={tab !== 'service'}>
        {tab === 'service' && page(true, <ServicePanel disabled={shutdownTakeover} onShutdown={() => setConfirmingShutdown(true)} />)}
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
        </OpenModelLogin>
        </LaunchView>
        {toast}
      </div>
    </div>
  )
}
