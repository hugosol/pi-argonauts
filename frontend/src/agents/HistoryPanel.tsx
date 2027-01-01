import { Fragment, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { NierButton } from '../app/NierButton'
import { fetchAgentHistory, type HistoryAgent, type HistoryPage, type HistoryQuery, type HistoryTag, type SavedMemo, type NativeRecordSelector, type NativeSessionRecord } from '../controllers/agentController'
import { STATE_LABELS } from '../sessions/SessionsPanel'
import type { SessionFeed, SessionView } from '../sessions/sessionFeed'
import { useSessionFeedSnapshot } from '../sessions/useSessionFeed'
import { findSession, ViewButton, type ViewActions } from '../sessions/useViewer'
import { HostFlag } from '../suites/SuiteUnit'
import { CommandIcon, TitleFlourish } from './AgentArt'
import { AgentLaunchDialog } from './AgentLaunchDialog'
import { HistoryMemo } from './HistoryMemo'
import { HistoryPagination, HistoryToolbar, useHistorySearch } from './HistoryToolbar'
import { TagList } from './HistoryTags'
import { ResumeAgent } from './ResumeAgent'

const PREVIEW_SIZE = 3
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' })
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' })

type HistoryState = { kind: 'loading' } | ({ kind: 'loaded'; editing: HistoryAgent[]; refreshFailed?: boolean } & HistoryPage) | { kind: 'error' }
type HistoryLaunch =
  | { rerun: NativeSessionRecord; retro?: never }
  | { rerun?: never; initialTaskId: 'task-retro'; retro: { selector: NativeRecordSelector; cwd: string | null; sessionFile?: string } }

type RecordActions = {
  view: ViewActions
  registered: SessionView[]
  launch: (options: HistoryLaunch) => void
}

function historyTime(entry: HistoryAgent | NativeSessionRecord) {
  return entry.lastConnectedAt ?? entry.firstRecordedAt
}

function RecordedAt({ at }: { at: number }) {
  const time = new Date(at)
  return <time dateTime={time.toISOString()}>{timeFormat.format(time)}</time>
}

function ConnectionTime({ entry }: { entry: HistoryAgent | NativeSessionRecord }) {
  return <span className="history-time">{entry.lastConnectedAt === undefined ? '首次收录：' : '最近接入：'}<RecordedAt at={historyTime(entry)} /></span>
}

function useLocalDay() {
  const [today, setToday] = useState(() => new Date().setHours(0, 0, 0, 0))
  useEffect(() => {
    // Activity may have hidden the directory while the local date changed.
    const now = new Date()
    setToday(now.setHours(0, 0, 0, 0))
    const midnight = now.setDate(now.getDate() + 1)
    const timer = window.setTimeout(() => setToday(new Date().setHours(0, 0, 0, 0)), midnight - Date.now())
    return () => window.clearTimeout(timer)
  }, [today])
  return today
}

function RecordDetails({ record }: { record: NativeSessionRecord }) {
  const { sessionId, firstRecordedAt, sessionFile, sourceTaskId, launchOptions } = record
  return <div className="history-details">
    <div>原生会话 ID：<code>{sessionId}</code></div>
    <div>首次收录时间：<RecordedAt at={firstRecordedAt} /></div>
    {sessionFile && <div>原生会话文件：<code>{sessionFile}</code></div>}
    {sourceTaskId && <div>来源 Task：<code>{sourceTaskId}</code></div>}
    {launchOptions ? <div>发起选项：<code>{launchOptions.harness}</code>
      {launchOptions.sendInitialMessage === false && <> · 仅启动</>}
      {launchOptions.dockId && <> · Dock <code>{launchOptions.dockId}</code></>}
      {launchOptions.suite && <> · Suite <code>{launchOptions.suite}</code></>}
      {launchOptions.trigger?.model && <> · 模型 <code>{launchOptions.trigger.model}</code></>}
      {launchOptions.trigger?.thinking && <> · 思考级别 <code>{launchOptions.trigger.thinking}</code></>}
      {launchOptions.trigger?.skill && <> · Skill <code>{launchOptions.trigger.skill}</code></>}
      {launchOptions.skillArgs && <> · Skill 参数 <code>{launchOptions.skillArgs}</code></>}
    </div> : <div>未记录可靠发起选项</div>}
  </div>
}

type TagActions = { library: HistoryTag[]; onToggle?: (name: string) => void }

function HistoryRecord({ agent, record, compact, registered, view, launch, library, onToggle }: RecordActions & TagActions & {
  agent: HistoryAgent
  record: NativeSessionRecord
  compact: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const { agentId } = agent
  const { sessionId, harness, displayName, cwd, sessionFile } = record
  const target = harness === 'pi' || harness === 'omp' ? { harness, sessionId, displayName } as const : null
  const selector = target && agentId !== undefined ? { agentId, harness: target.harness, sessionId } : null
  const current = target ? findSession(registered, target) : undefined
  const state = current?.online ? current.state : undefined
  const Chevron = expanded ? ChevronDown : ChevronRight

  return <li className="history-record" aria-label={displayName}>
    <div className="history-record__summary">
      <div className="history-record__title">
        <strong className={compact ? 'entry-title history-name' : 'entry-title'}>
          <TitleFlourish chapter={compact && agentId !== undefined} />{displayName}
        </strong>
        {compact && <TagList tags={agent.tags} library={library} onToggle={onToggle} />}
        {current && <span className="history-presence" data-state={state}>
          {!current.online ? '已离线' : state ? STATE_LABELS[state] : '状态同步中'}
        </span>}
      </div>
      <div className="history-record__meta">
        <span className="history-harness">{target ? <><HostFlag host={target.harness} />{harness.toUpperCase()}</> : '未知宿主'}</span>
        <ConnectionTime entry={record} />
        <NierButton variant="quiet" className="history-disclosure" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Chevron size={15} aria-hidden="true" />会话详情
        </NierButton>
      </div>
      {cwd && <div className="history-record__path">{cwd}</div>}
      {compact && agentId !== undefined && historyTime(agent) !== historyTime(record) && <div>分组<ConnectionTime entry={agent} /></div>}
      {current && <p className="history-registration" aria-live="polite">{current.online
        ? '此原生会话已在线接入，不能 Resume。'
        : '此原生会话已离线，但登记仍保留，暂不能 Resume。'}</p>}
      {!selector && <p className="history-registration">{!target ? '未知宿主，无法查看、恢复或复盘。' : '尚未确定 Agent 分组，不能 Resume 或 Retro。'}</p>}
    </div>
    <div className="history-record__actions">
      {target ? <ViewButton view={view} target={target} /> : <NierButton disabled><CommandIcon action="view" />view</NierButton>}
      {selector ? <ResumeAgent record={selector} disabled={current !== undefined}
        onRestored={actualId => view.onView({
          harness: selector.harness, sessionId: actualId, displayName: actualId === sessionId ? displayName : actualId,
        }, 'background')} /> : <NierButton className="history-resume" disabled><CommandIcon action="resume" />Resume</NierButton>}
      <NierButton onClick={() => launch({ rerun: record })}><CommandIcon action="rerun" />Rerun</NierButton>
      <NierButton disabled={!selector} onClick={() => {
        if (selector) launch({ initialTaskId: 'task-retro', retro: { selector, cwd: cwd ?? null, sessionFile } })
      }}><CommandIcon action="retro" />Retro</NierButton>
    </div>
    {expanded && <RecordDetails record={record} />}
  </li>
}

function HistoryChapter({ agent, full, displaced, onEdit, onClose, onLibraryChange, ...actions }: RecordActions & TagActions & {
  onLibraryChange: (library: HistoryTag[]) => void
  agent: HistoryAgent
  full: boolean
  displaced: boolean
  onEdit: () => void
  onClose?: (saved?: SavedMemo) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const { agentId, title, records } = agent
  const compact = !displaced && (agentId === undefined || (records.length === 1 && records[0].displayName === title))
  const multiple = !displaced && records.length > 1
  const closed = multiple && collapsed
  const Chevron = closed ? ChevronRight : ChevronDown
  const memo = agentId !== undefined && <HistoryMemo key="memo" directory="agent" agentId={agentId} title={title} memo={agent.memo}
    tags={agent.tags} library={actions.library} onLibraryChange={onLibraryChange} onEdit={onEdit} onClose={onClose} />
  const preview = !full && records.length > PREVIEW_SIZE
  const visible = preview && !showAll ? records.slice(0, PREVIEW_SIZE) : records

  const heading = !compact && <span className="entry-title history-name"><TitleFlourish chapter />{title}</span>
  return <article className="history-chapter" aria-label={title} data-compact={compact}>
    {!compact && <header className="history-chapter__header">
      <h3>{multiple ? <NierButton variant="quiet" aria-expanded={!closed} onClick={() => setCollapsed(!closed)}>
        {heading}<Chevron size={18} aria-hidden="true" />
      </NierButton> : heading}</h3>
      <TagList tags={agent.tags} library={actions.library} onToggle={actions.onToggle} />
      {!displaced && <span>{records.length} 条会话</span>}
      <ConnectionTime entry={agent} />
    </header>}
    {!compact && memo}
    {displaced ? <p>此 Agent 已不在当前页，仍可完成备注编辑。</p>
      : records.length === 0 ? <p>尚无原生会话记录</p>
      : <ul className="history-records" aria-label="原生会话记录" hidden={closed}>
        {visible.map(record => <HistoryRecord key={JSON.stringify([record.harness, record.sessionId])}
          agent={agent} record={record} compact={compact} {...actions} />)}
      </ul>}
    {compact && memo}
    {!closed && preview && <NierButton variant="quiet" className="history-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
      {showAll ? '收起其余会话' : `展开其余 ${records.length - PREVIEW_SIZE} 条`}
    </NierButton>}
  </article>
}

export function HistoryPanel({ feed, agentId, view }: { feed: SessionFeed; view: ViewActions; agentId?: string }) {
  const panel = useRef<HTMLElement>(null)
  const [launch, setLaunch] = useState<HistoryLaunch | null>(null)
  const [selection, setSelection] = useState<HistoryQuery>({ page: 1, q: '', tags: [] })
  const { keyword, composing, search, library, setLibrary, toggle } = useHistorySearch(selection, navigate)
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<HistoryState>({ kind: 'loading' })
  const snapshot = useSessionFeedSnapshot(feed)
  const filtered = !!selection.q || selection.tags.length > 0
  const waiting = composing || keyword !== selection.q
  const historyRevision = snapshot.historyRevision
  const settled = useRef<{ selection: typeof selection; agentId?: string; historyRevision: number; revision: number } | null>(null)
  const today = useLocalDay()
  const previousDate = new Date(today)
  const yesterday = previousDate.setDate(previousDate.getDate() - 1)

  function navigate(next: HistoryQuery) {
    setState({ kind: 'loading' })
    setSelection(next)
  }

  useEffect(() => {
    if (composing || keyword === selection.q) return
    const timer = window.setTimeout(() => navigate({ ...selection, page: 1, q: keyword }), 300)
    return () => window.clearTimeout(timer)
  }, [composing, keyword, selection])

  // A new visit must re-read durable history even if no feed event was observed while hidden.
  useEffect(() => () => { settled.current = null }, [])

  useEffect(() => {
    // Defer feed refreshes during composition/debounce. Cancelled input alone needs no new read.
    const last = settled.current
    if (waiting || (last?.selection === selection && last.agentId === agentId && last.historyRevision === historyRevision && last.revision === revision)) return
    settled.current = null
    const controller = new AbortController()
    void fetchAgentHistory(agentId === undefined ? selection : { agentId }, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return
        setLibrary(body.tagLibrary ?? [])
        setState(previous => ({ kind: 'loaded', ...body, editing: previous.kind === 'loaded' ? previous.editing : [] }))
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setState(previous => previous.kind === 'loaded' ? { ...previous, refreshFailed: true } : { kind: 'error' })
      })
      .finally(() => {
        if (!controller.signal.aborted) settled.current = { selection, agentId, historyRevision, revision }
      })
    return () => controller.abort()
  }, [selection, agentId, historyRevision, revision, waiting, setLibrary])

  function closeEditor(editor: HistoryAgent, saved?: SavedMemo) {
    setState(previous => {
      if (previous.kind !== 'loaded' || !previous.editing.includes(editor)) return previous
      const editing = previous.editing.filter(agent => agent !== editor)
      const sessions = saved === undefined ? previous.sessions : previous.sessions.map(agent =>
        agent.agentId === editor.agentId ? { ...agent, memo: saved.memo, tags: saved.tags } : agent)
      return { ...previous, sessions, editing }
    })
    // A read started before this save may still contain the previous memo.
    if (saved && (filtered || !settled.current)) setRevision(value => value + 1)
  }

  const pagination = state.kind === 'loaded' && agentId === undefined && !waiting
    ? { panel, page: state.page, totalPages: state.totalPages, total: state.total, navigate: (page: number) => navigate({ ...selection, page }) } : undefined
  // A refresh can move an Agent off this page. Keep its editor mounted until the user finishes or navigates.
  const editing = state.kind === 'loaded' ? state.editing : []
  const sessions = state.kind === 'loaded' ? state.sessions : []
  const displaced = editing.length ? editing.filter(edit => !sessions.some(agent => agent.agentId === edit.agentId)) : editing
  const rows = displaced.length ? sessions.concat(displaced) : sessions
  let previousDay: number | undefined

  return <section ref={panel} tabIndex={-1} aria-label="Agent 历史" data-testid="agent-history" className="history-panel agent-history">
    {launch !== null && <AgentLaunchDialog
      key={'initialTaskId' in launch ? `retro:${JSON.stringify(launch.retro.selector)}` : `rerun:${JSON.stringify([launch.rerun.harness, launch.rerun.sessionId])}`}
      {...launch}
      onClose={() => setLaunch(null)}
    />}
    {agentId === undefined && <HistoryToolbar
      search={{ ...search, label: '搜索历史', placeholder: '名称、备注或选择标签' }}
      pagination={pagination}
    />}
    {snapshot.connection === 'interrupted' && <p role="status">会话观察连接中断，登记和工作状态可能已经过期。</p>}
    {state.kind === 'loading' && <p role="status">正在读取 Agent 历史…</p>}
    {(state.kind === 'error' || (state.kind === 'loaded' && state.refreshFailed)) && <p role="alert">
      {state.kind === 'error' ? '读取 Agent 历史失败，未确认历史数据。' : '刷新 Agent 历史失败，当前显示的是上次读取的结果。'}
      <NierButton variant="quiet" disabled={waiting} onClick={() => setRevision(value => value + 1)}>重试</NierButton>
    </p>}
    {state.kind === 'loaded' && sessions.length === 0 && <p role="status">{agentId !== undefined ? '此 Agent 没有历史记录。'
      : selection.tags.length ? '没有匹配的历史。请更换标签或搜索条件。'
      : selection.q ? '没有匹配的历史。请更换关键词。' : '尚无 Agent 历史。已登记的会话会收录在这里。'}</p>}
    {rows.length > 0 && <div role="group" aria-label="Agent 历史目录" className="history-directory">
      {rows.map((agent, index) => {
        const editor = editing.find(edit => edit.agentId === agent.agentId)
        const standalone = agent.agentId === undefined ? agent.records[0] : undefined
        const day = new Date(historyTime(standalone ?? agent)).setHours(0, 0, 0, 0)
        const showDay = day !== previousDay && index < sessions.length
        previousDay = day
        // Key chapters, not the changing date boundaries, to preserve drafts, disclosures and action feedback.
        return <Fragment key={standalone ? JSON.stringify([standalone.harness, standalone.sessionId]) : `agent:${agent.agentId}`}>
          {showDay && <h2 className="history-day">
            {day === today ? '今日' : day === yesterday ? '昨日' : null}
            <span>{dateFormat.format(day)}</span>
          </h2>}
          <HistoryChapter agent={agent} displaced={index >= sessions.length} registered={snapshot.sessions} view={view} launch={setLaunch}
            full={agentId !== undefined || filtered} library={library} onLibraryChange={setLibrary}
            onToggle={agentId === undefined ? toggle : undefined}
            onEdit={() => setState(previous => previous.kind === 'loaded' ? { ...previous, editing: [...previous.editing, agent] } : previous)}
            onClose={editor && (saved => closeEditor(editor, saved))} />
        </Fragment>
      })}
    </div>}
    {pagination && <HistoryPagination {...pagination} position="bottom" />}
  </section>
}
