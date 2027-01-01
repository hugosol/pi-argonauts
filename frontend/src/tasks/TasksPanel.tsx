import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { flushSync } from 'react-dom'
import { Ellipsis, SlidersHorizontal } from 'lucide-react'
import { HandheldTaskBack, HandheldTaskCard, TaskCard } from './TaskCard'
import { BackgroundLibrary } from './BackgroundLibrary'
import { CardAppearance } from './CardAppearance'
import { TaskChapters } from './TaskChapters'
import { CutoverDialog } from './CutoverDialog'
import { indexBehaviorsByTask, isTaskVisible } from './taskVisibility'
import { modelCompatibility } from './TaskModelControls'
import { TaskSelectionControls, TaskSuiteControl, skillUnavailable, suiteCompatibility } from './TaskSelectionControls'
import { AgentLaunchDialog } from '../agents/AgentLaunchDialog'
import type { ConsoleAgent } from '../controllers/agentController'
import { MobileHeader } from '../app/MobileHeader'
import { MobileSheet } from '../app/MobileSheet'
import { observeVisualViewport, useIsMobile } from '../app/viewport'
import { NierButton } from '../app/NierButton'
import { NierTitleText } from '../app/NierTitleText'
import { VisibilityFilter } from '../app/Workbench'
import { EditableTitle } from '../app/EditableTitle'
import { useToast } from '../app/Toast'
import {
    createTask,
    deleteTask,
    fetchTasks,
    missingTaskReason,
    updateTask,
    updateTaskGroup,
    type Task,
    type TaskInput,
    type TaskList,
    type TaskOptions,
    type TaskResult,
} from '../controllers/taskController'
import { fetchDocks, type DockRegistration } from '../controllers/dockController'
import { listBehaviors, type Behavior } from '../controllers/behaviorController'
import { DockOptions } from '../app/DockOptions'
import { announceGroupChange, GroupButton } from '../app/entityGroups'
import { EntityLinkLabel } from '../app/EntityLinkLabel'
import { suiteOption } from '../controllers/suiteController'
import { useSuiteRefresh } from '../suites/useSuiteRefresh'
import { type SchedulerNavigation, createBehaviorLaunch } from '../scheduler/navigation'


type Dialog = { options: TaskOptions } & (
  | { kind: 'create' }
  | { kind: 'edit'; id: string; initial: TaskInput; group: string | null }
)

function TaskIssues({ issues }: { issues: TaskList['issues'] }) {
  if (!issues?.length) return null
  return (
    <details open className="dock-feedback task-issues" data-kind="error" aria-labelledby="task-issues-title">
      <summary id="task-issues-title">Task 定义异常</summary>
      <ul>{issues.map(issue => issue.code === 'task-id-conflict'
        ? <li key={`conflict:${issue.id}`}>
          <strong>Task ID 冲突</strong> <code>{issue.id}</code>
          <dl>{issue.sources.map(({ path, name, index }) => (
            <div key={`${path}:${index}`}>
              <dt>{name}</dt><dd><code>{path}</code> · 第 {index + 1} 项</dd>
            </div>
          ))}</dl>
        </li>
        : <li key={issue.path}>
          <strong>{issue.code === 'tasks-corrupt' ? '文件损坏' : '无法读取'}</strong> <code>{issue.path}</code>
          <p>{issue.message}</p>
        </li>)}
      </ul>
    </details>
  )
}

/** 把一次失败归一化成面向使用者的说明；未得到可用响应时明确说“无法确认”。 */
function describeFailure(result: TaskResult, action: string): string {
  return result.kind === 'rejected'
    ? result.message
    : `无法确认 Task${action}结果：请求没有得到可用响应。`
}

/** Task 的展示值：默认值不显示成具体模型或级别。 */
function modelLabel(task: Pick<Task, 'model'>): string {
  return task.model === 'default' ? '沿用 Harness 默认值' : task.model
}

function thinkingLabel(task: Pick<Task, 'thinking'>): string {
  return task.thinking === 'default' ? '沿用 Harness 默认值' : task.thinking
}

function skillLabel(task: Pick<Task, 'skill'>): string {
  return task.skill === null ? '无' : `/${task.skill}`
}

function suiteLabel(task: Pick<Task, 'suite'>, options: TaskOptions): string {
  if (task.suite == null) return '不选 Suite'
  const suite = options.suites?.find(suite => suite.suiteType === 'feature' && suite.id === task.suite)
  return suite ? suiteOption(suite) : `${task.suite}（不可用）`
}

/** 新增 Task 的初始表单：harness 必须有固定选择，其余使用默认值。 */
function TaskSummary({ task, options }: { task: Task; options: TaskOptions }) {
  const harness = task.harness === 'pi-durable' ? task.harness : task.harness === 'omp' ? 'OMP' : 'Pi'
  const model = task.model === 'default' ? '默认模型' : task.model
  const thinking = task.thinking === 'default' ? '默认思考级别' : `思考：${task.thinking}`
  return <>
    <p>{harness} · {model} · {thinking}</p>
    <p>{task.suite == null ? '不选 Suite' : `Suite：${suiteLabel(task, options)}`}</p>
  </>
}

function emptyDraft(harness: TaskInput['harness']): TaskInput {
  return {
    name: '',
    harness,
    taskType: 'normal',
    model: 'default',
    thinking: 'default',
    skill: null,
    prompt: '',
    suite: null,
    defaultDock: null,
  }
}

/** 编辑时把已保存值放回表单。 */
function draftFrom(task: Task): TaskInput {
  return {
    name: task.name,
    harness: task.harness,
    taskType: task.taskType,
    model: task.model,
    thinking: task.thinking,
    skill: task.skill,
    prompt: task.prompt,
    suite: task.suite ?? null,
    defaultDock: task.defaultDock ?? null,
    ...(task.cardStyle && { cardStyle: task.cardStyle }),
  }
}

/**
 * Task：`task` 入口中的新增、查看、编辑与删除。
 *
 * Task 由后端持久保存，电脑与手机读取同一份。页面不缓存列表：每次进入 task 入口都重新读取，
 * 保存/删除成功后才用后端返回的完整列表更新界面；保存失败不表示已保存。
 */
export function TasksPanel({ active, editRequest, onEditRequestHandled, detailRequest, onNavigate, onConsoleLaunched }: {
  onConsoleLaunched?: (agent: ConsoleAgent) => void
  active: boolean
  editRequest: { id: string } | null
  onEditRequestHandled: () => void
  /** Fresh object per cross-link: discard the draft, refresh saved data, clear filters and reveal details. */
  detailRequest?: { id: string }
  onNavigate?: (target: SchedulerNavigation) => void
}) {
  const mobile = useIsMobile()
  const [data, setData] = useState<TaskList | null>(null)
  const [loading, setLoading] = useState(false)
  const [listFailure, setListFailure] = useState<string | null>(null)
  const { toast, setToast: setFeedback } = useToast(active, 'task-feedback')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [actionsId, setActionsId] = useState<string | null>(null)
  const [cutoverOpen, setCutoverOpen] = useState(false)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const editorTrigger = useRef<HTMLElement | null>(null)
  const [launchTaskId, setLaunchTaskId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [harnessFilter, setHarnessFilter] = useState('all')
  const [visibleOnly, setVisibleOnly] = useState(true)
  const [behaviors, setBehaviors] = useState<Behavior[] | null>(null)
  const [behaviorFailure, setBehaviorFailure] = useState<string | null>(null)
  const [behaviorRefresh, setBehaviorRefresh] = useState(0)
  const behaviorsByTask = useMemo(() => indexBehaviorsByTask(behaviors ?? []), [behaviors])
  const [view, setView] = useState<'cards' | 'list'>('cards')
  const [detailId, setDetailId] = useState<string | null>(null)
  const cards = view === 'cards' && detailId === null
  const [renameContext, setRenameContext] = useState(0)
  const targetDetail = useRef<HTMLDetailsElement>(null)
  const revealDetail = useRef(false)
  const editorRequest = useRef(0)


  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setBehaviors(null)
    setBehaviorFailure(null)
    void listBehaviors(controller.signal).then(catalog => {
      if (!controller.signal.aborted) setBehaviors(catalog.behaviors)
    }).catch(error => {
      if (!controller.signal.aborted) setBehaviorFailure(error instanceof Error ? error.message : '共享 Behavior 目录读取失败。')
    })
    return () => controller.abort()
  }, [active, behaviorRefresh])

  useEffect(() => {
    if (active) setVisibleOnly(true)
    else {
      setDetailId(null)
      setCutoverOpen(false)
    }
  }, [active])

  useEffect(() => {
    if (!detailRequest) return
    setRenameContext(value => value + 1)
    discardDraft()
    setDetailId(null)
    setQuery('')
    setHarnessFilter('all')
    setVisibleOnly(false)
    setLoading(true)
    let cancelled = false
    void fetchTasks().then(result => {
      if (cancelled) return
      setLoading(false)
      if (result.kind !== 'ok') {
        setData(null)
        setListFailure(describeFailure(result, '详情读取'))
        return
      }
      setData(result)
      setListFailure(null)
      if (result.tasks.some(task => task.id === detailRequest.id)) {
        revealDetail.current = true
        setDetailId(detailRequest.id)
      } else setFeedback({ kind: 'error', text: missingTaskReason(result, detailRequest.id) ?? '目标 Task 不存在：可能已被删除。' })
    })
    return () => { cancelled = true }
  }, [detailRequest])

  useEffect(() => {
    const element = targetDetail.current
    if (!active || !element || !revealDetail.current) return
    revealDetail.current = false
    element.open = true
    const group = element.parentElement?.closest('details')
    if (group instanceof HTMLDetailsElement) group.open = true
    element.querySelector('summary')?.focus({ preventScroll: true })
    element.scrollIntoView?.({ block: 'nearest' })
  }, [active, data, detailId, behaviors])

  useEffect(() => {
    if (!active || !mobile) {
      setFiltersOpen(false)
      setActionsId(null)
    }
  }, [active, mobile])

  function discardDraft() {
    setActionsId(null)
    setFiltersOpen(false)
    editorRequest.current += 1
    editorTrigger.current = null
    setFeedback(null)
    setDialog(null)
    setLoading(false)
    setDeleteTarget(null)
    setCutoverOpen(false)
    setLaunchTaskId(null)
  }

  useEffect(() => {
    if (dialog !== null) return
    editorTrigger.current?.focus({ preventScroll: true })
    editorTrigger.current = null
  }, [dialog])

  useEffect(() => {
    const element = deleteDialog.current
    if (deleteTarget === null || element === null) return
    // 由原生弹窗聚焦首个按钮；提前 autoFocus 会丢失用于关闭后恢复的触发按钮。
    element.showModal()
    return () => element.close()
  }, [deleteTarget])

  const suiteRevision = useSuiteRefresh(active)
  useEffect(() => {
    if (!active) return

    let cancelled = false
    setLoading(true)
    void fetchTasks().then((result) => {
      if (cancelled) return
      setLoading(false)
      if (result.kind === 'ok') {
        setData(result)
        setListFailure(null)
      } else {
        setData(null)
        setListFailure(describeFailure(result, '列表读取'))
      }
    })
    return () => {
      cancelled = true
    }
  }, [active, suiteRevision])

  useEffect(() => {
    if (!active || !editRequest) return
    void openEditor(editRequest.id)
    onEditRequestHandled()
  }, [active, editRequest])

  async function openEditor(taskId?: string) {
    setFeedback(null)
    const request = ++editorRequest.current
    editorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLoading(true)
    const result = await fetchTasks()
    if (request !== editorRequest.current) return
    setLoading(false)
    if (result.kind !== 'ok') {
      setFeedback({ kind: 'error', text: describeFailure(result, '选项读取') })
      return
    }
    setData(result)
    const current = taskId === undefined ? undefined : result.tasks.find((entry) => entry.id === taskId)
    if (taskId !== undefined && !current) {
      setFeedback({ kind: 'error', text: missingTaskReason(result, taskId) ?? '目标 Task 不存在：可能已被删除。' })
      return
    }
    setDialog(current
      ? { kind: 'edit', id: current.id, initial: draftFrom(current), group: current.group ?? null, options: result.options }
      : { kind: 'create', options: result.options })
  }

  function openCreate() { void openEditor() }
  function openEdit(task: Task) { void openEditor(task.id) }

  function closeDeleteDialog() {
    deleteDialog.current?.close()
    setDeleteTarget(null)
  }

  async function remove(task: Task) {
    closeDeleteDialog()
    setDeleting(task.id)
    setFeedback(null)
    const result = await deleteTask(task.id)
    setDeleting(null)
    if (result.kind === 'ok') {
      setData(result)
      setListFailure(null)
      setFeedback({ kind: 'success', text: `已删除 Task：${task.name}` })
    } else {
      // 删除失败时列表保持此前从后端读到的值。
      setFeedback({ kind: 'error', text: describeFailure(result, '删除') })
    }
  }

  async function renameTask(id: string, name: string) {
    setFeedback(null)
    setSaving(true)
    try {
      // Task 没有名称专用接口；先读取最新定义，避免覆盖列表读取后改动的其他字段。
      const latest = await fetchTasks()
      if (latest.kind !== 'ok') throw new Error(describeFailure(latest, '名称读取'))
      const current = latest.tasks.find(task => task.id === id)
      if (!current) throw new Error(missingTaskReason(latest, id) ?? '目标 Task 不存在：可能已被删除。')
      const result = await updateTask(id, { ...draftFrom(current), name })
      if (result.kind !== 'ok') throw new Error(describeFailure(result, '名称保存'))
      setData(result)
      setListFailure(null)
      setFeedback({ kind: 'success', text: `已重命名为：${name}` })
    } finally {
      setSaving(false)
    }
  }

  async function changeGroup(task: Task, group: string | null) {
    setFeedback(null)
    const result = await updateTaskGroup(task.id, group)
    if (result.kind !== 'ok') throw new Error(describeFailure(result, '分组保存'))
    setData(result)
    const destination = group === null ? '未分组' : `「${group}」`
    setFeedback({ kind: 'success', text: `已将「${task.name}」移至${destination}` })
  }

  const groups = useMemo(() => data?.tasks.map(task => task.group) ?? [], [data])
  const busy = saving || deleting !== null
  const cutover = data?.options.cutover
  const cutoverError = cutover?.enabled && cutover.error
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleTasks = (data?.tasks ?? []).filter(task =>
    (!visibleOnly || (behaviors !== null && isTaskVisible(behaviorsByTask.get(task.id)))) &&
    (harnessFilter === 'all' || task.harness === harnessFilter) &&
    (!normalizedQuery || [task.name, task.harness, task.taskType, task.model, task.skill ?? '', task.suite ?? '',
      data?.options.suites?.find(suite => suite.id === task.suite)?.name ?? '']
      .some(value => value.toLocaleLowerCase().includes(normalizedQuery))))

  const cutoverLabel = cutover?.enabled
    ? `Cutover · ${data?.options.labels?.models?.[cutover.model] ?? cutover.model} · ${cutover.thinking}${cutoverError ? '（异常）' : ''}`
    : 'Cutover'
  const cutoverButton = <NierButton className="task-cutover" data-testid="task-cutover-open" aria-haspopup="dialog"
    variant={cutoverError ? 'danger' : cutover?.enabled ? 'primary' : 'secondary'}
    disabled={!data || busy || loading} onClick={() => { setFeedback(null); setCutoverOpen(true) }}>
    {cutoverLabel}
  </NierButton>
  const createButton = <NierButton data-testid="task-create-open" disabled={data === null} onClick={openCreate}>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.5">
      <path d="M1 7h12M7 1v12" />
    </svg>
    新增 Task
  </NierButton>

  const views = (
    <div className="task-views" role="group" aria-label="Task 视图">
      <NierButton title="卡片视图" aria-label="切换到卡片视图" aria-pressed={cards} onClick={() => {
        setDetailId(null)
        setView('cards')
      }}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
          <path d="M2 2h6v6H2zM10 2h6v6h-6zM2 10h6v6H2zM10 10h6v6h-6z" />
        </svg>
      </NierButton>
      <NierButton title="列表视图" aria-label="切换到列表视图" aria-pressed={!cards} onClick={() => setView('list')}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.7">
          <path d="M1 4h2m2 0h12M1 9h2m2 0h12M1 14h2m2 0h12" />
        </svg>
      </NierButton>
    </div>
  )
  const filters = data && <>
    <select aria-label="Harness" value={harnessFilter} onChange={event => setHarnessFilter(event.target.value)}>
      <option value="all">全部 Harness</option>
      {data.options.harnesses.map(harness => <option key={harness} value={harness}>{data.options.labels?.harnesses?.[harness] ?? harness}</option>)}
    </select>
    <VisibilityFilter entity="Task" matched={visibleTasks.length} total={data.tasks.length}
      visibleOnly={visibleOnly} onVisibilityChange={setVisibleOnly}
      hasOtherFilters={query !== '' || harnessFilter !== 'all'}
      clearOtherFilters={() => { setQuery(''); setHarnessFilter('all') }} />

  </>
  const filterCount = Number(harnessFilter !== 'all') + Number(visibleOnly)
  const selected = mobile && actionsId ? visibleTasks.find(task => task.id === actionsId) : undefined

  function launchBlock(task: Task) {
    if (task.taskType === 'manager') return '流程管理者由 Map 发起。'
    if (task.taskType === 'chief') return '请从 Console 发起需求分流者。'
    if (behaviors === null) return behaviorFailure ? '关联 Behavior 读取失败，无法确认可见性。' : '正在读取关联 Behavior。'
    if (!isTaskVisible(behaviorsByTask.get(task.id))) return '关联的 Behavior 均不可见。'
    return null
  }

  const blocked = selected && launchBlock(selected)
  return (
    <BackgroundLibrary active={active}>
    <section className="tasks workbench" data-testid="tasks" aria-label={mobile ? 'Task' : undefined} aria-labelledby={mobile ? undefined : 'tasks-title'}>
      {mobile && <MobileHeader title="Task" primary={views} more={<>{createButton}{cutoverButton}</>} />}
      <header className="task-toolbar">
        {!mobile && <h1 id="tasks-title"><NierTitleText>Task</NierTitleText></h1>}
        {data !== null && <div className="task-filters">
          <label className="task-search">
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
            </svg>
            <input type="search" aria-label="搜索 Task" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="搜索 Task" title="按名称、模型或 Suite 搜索" />
            {mobile && <span role="status" className="task-count">{visibleTasks.length} / {data.tasks.length}</span>}
          </label>
          {mobile ? <>
            <NierButton className="task-filter-trigger" aria-haspopup="dialog" aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(true)}>
              <SlidersHorizontal size={16} aria-hidden="true" />筛选{filterCount > 0 && <span>{filterCount}</span>}
            </NierButton>
            {filtersOpen && <MobileSheet title="筛选 Task" className="task-filter-sheet" onClose={() => setFiltersOpen(false)}>
              {filters}
            </MobileSheet>}
          </> : filters}
        </div>}
        {!mobile && <div className="work-actions">{cutoverButton}{views}{createButton}</div>}
        {mobile && cutover?.enabled && <p className="task-cutover-status" role="status">{cutoverLabel}</p>}
      </header>

      {selected && data && <MobileSheet title="Task 操作" className="task-actions-sheet" onClose={() => setActionsId(null)}>
        <HandheldTaskBack task={selected}>
          <h2>{selected.name}</h2>
          <TaskSummary task={selected} options={data.options} />
          <p>默认 Dock：{selected.defaultDock ?? '未设置'}</p>
        </HandheldTaskBack>
        <div className="task-sheet-actions">
          {blocked ? <p>不可发起：{blocked}</p> : <NierButton variant="primary" disabled={busy}
            onClick={() => { setActionsId(null); setLaunchTaskId(selected.id) }}>发起 Agent</NierButton>}
          <GroupButton label="调整分组" name={selected.name} group={selected.group} names={groups} disabled={busy}
            onSave={async group => { await changeGroup(selected, group); setActionsId(null) }} />
          <NierButton data-testid="task-edit" disabled={busy} onClick={() => {
            // Restore the sheet trigger before the editor captures its return focus.
            flushSync(() => setActionsId(null))
            openEdit(selected)
          }}>编辑 Task</NierButton>
          <NierButton data-testid="task-delete" variant="danger" disabled={busy}
            onClick={() => { setActionsId(null); setDeleteTarget(selected) }}>删除 Task</NierButton>
        </div>
      </MobileSheet>}

      {cutoverError && <p className="dock-feedback" data-kind="error" role="alert">Cutover 异常：{cutoverError}</p>}
      {cutoverOpen && data && <CutoverDialog options={data.options} onUpdate={setData} onClose={() => setCutoverOpen(false)} />}
      <TaskIssues issues={data?.issues} />

      {dialog === null && toast}

      {loading && data === null && (
        <p className="docks__loading" data-testid="task-loading" role="status">
          正在读取 Task……
        </p>
      )}

      {behaviorFailure !== null && <p className="dock-error" role="alert" data-testid="task-behavior-error">
        无法读取关联 Behavior：{behaviorFailure} <button type="button" className="dock-dialog__cancel" onClick={() => setBehaviorRefresh(value => value + 1)}>重试</button>
      </p>}

      {listFailure !== null && (
        <p className="dock-error" data-testid="task-list-error" role="alert">
          {listFailure}
        </p>
      )}

      {data !== null &&
        (data.tasks.length === 0 ? (
          <p className="docks__empty" data-testid="task-empty">
            {data.issues?.length ? '暂无可用的 Task。' : '尚未保存任何 Task。'}
          </p>
        ) : (
          <div data-testid="task-list">
            {visibleOnly && behaviors === null && behaviorFailure === null && <p role="status">正在读取关联 Behavior……</p>}
            {visibleTasks.length === 0 && (!visibleOnly || behaviors !== null) && <p className="tasks__empty">没有匹配的 Task。试试其他关键词，或清除筛选。</p>}
            <TaskChapters all={data.tasks} items={visibleTasks} cards={cards}>{task => {
              const linked = behaviorsByTask.get(task.id)
              const canLaunch = !launchBlock(task)
              const launch = () => setLaunchTaskId(task.id)
              const more = () => setActionsId(task.id)
              if (cards && mobile) return <HandheldTaskCard key={task.id} task={task} onMore={more}
                onLaunch={canLaunch && !busy ? launch : undefined} />
              const actions = !mobile && <>
                <GroupButton name={task.name} group={task.group} names={groups} disabled={busy} onSave={group => changeGroup(task, group)} />
                <NierButton className="task-item__edit" data-testid="task-edit" title="编辑" aria-label="编辑"
                  disabled={busy} onClick={() => openEdit(task)}>
                  {cards ? <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <path d="m4 16 13-13 4 4-13 13-5 1 1-5ZM14 6l4 4" />
                  </svg> : '编辑'}
                </NierButton>
                <NierButton variant="danger" className="work-delete" data-testid="task-delete" title="删除" aria-label="删除"
                  disabled={busy} onClick={() => setDeleteTarget(task)}>
                  {cards ? <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
                  </svg> : deleting === task.id ? '删除中…' : '删除'}
                </NierButton>
              </>
              if (cards) return <TaskCard key={task.id} task={task} model={modelLabel(task)} thinking={thinkingLabel(task)}
                onLaunch={canLaunch && !busy ? launch : undefined}>{actions}</TaskCard>

              const { issue } = suiteCompatibility(task, data.options)
              const unique = linked?.length === 1 ? linked[0] : null
              const label = behaviorFailure ? 'Behavior 读取失败' : behaviors === null ? '正在读取 Behavior…' : linked && linked.length > 1 ? '关联冲突' : unique ? unique.name : '无关联 Behavior'
              const create = canLaunch && !linked?.length
              const action = unique ? `打开 Behavior：${unique.name}` : label
              const behaviorButton = <NierButton className="task-item__behavior" data-testid="task-linked-behavior"
                title={create ? '为此 Task 创建 Behavior' : action} aria-label={action}
                disabled={busy || !onNavigate || (!unique && !create)}
                onClick={() => {
                  discardDraft()
                  onNavigate?.(unique ? { kind: 'behavior', id: unique.id } : createBehaviorLaunch('task', task.id))
                }}><EntityLinkLabel kind="behavior" name={label} /></NierButton>
              return <li
                key={task.id}
                className="task-item"
                data-testid="task-item"
                data-task-id={task.id}
              >
                <div className="task-item__overview">
                  <div className="task-item__identity">
                    <EditableTitle
                      key={`${task.id}:${renameContext}`}
                      value={task.name}
                      label="Task 名称"
                      heading="h2"
                      className="task-item__name"
                      active={active && !loading && dialog === null && deleteTarget === null && launchTaskId === null}
                      disabled={saving || deleting !== null}
                      onSave={name => renameTask(task.id, name)}
                    />
                    <p className="task-item__meta"><span className="task-item__harness">{task.harness}</span><span>{task.taskType === 'manager' ? '流程管理者' : task.taskType === 'chief' ? '需求分流者' : '普通 Task'}</span></p>
                  </div>
                  {mobile ? <div className="task-comparison">
                    <TaskSummary task={task} options={data.options} />
                  </div> : <>
                    <div className="task-item__model"><span className="task-item__label">模型 / 思考</span><p>{modelLabel(task)}</p><small>思考：{thinkingLabel(task)}</small></div>
                    <div className="task-item__suite"><span className="task-item__label">Suite</span><p>{suiteLabel(task, data.options)}</p></div>
                  </>}
                  <div className={mobile ? 'task-item__actions' : 'work-actions task-item__actions'}>
                    {!mobile && behaviorButton}
                    {canLaunch ? <NierButton className="task-item__launch" data-testid="task-launch-agent"
                      disabled={busy} onClick={launch}>{mobile ? '发起' : '发起 Agent'}</NierButton>
                      : mobile && <span className="task-unavailable">不可发起</span>}
                    {mobile ? <NierButton variant="quiet" aria-haspopup="dialog" aria-label={`更多操作：${task.name}`} onClick={more}>
                      <Ellipsis size={20} aria-hidden="true" />
                    </NierButton> : actions}
                  </div>
                </div>
                {issue && <p className="dock-error" role="alert">{issue}</p>}
                <details className="task-item__details" ref={detailId === task.id ? targetDetail : undefined}>
                  <summary>查看配置与提示词<span aria-hidden="true" /></summary>
                  {mobile && behaviorButton}
                <dl className="task-item__fields">
                  <div><dt>Task 类型</dt><dd>{task.taskType}</dd></div>
                  <div><dt>Suite</dt><dd className="task-item__reference">{suiteLabel(task, data.options)}</dd></div>
                  <div>
                    <dt>harness</dt>
                    <dd>{task.harness}</dd>
                  </div>
                  <div>
                    <dt>model</dt>
                    <dd className="task-item__resource">{modelLabel(task)}</dd>
                  </div>
                  <div>
                    <dt>thinking</dt>
                    <dd>{thinkingLabel(task)}</dd>
                  </div>
                  <div>
                    <dt>Skill</dt>
                    <dd className="task-item__resource">{skillLabel(task)}</dd>
                  </div>
                </dl>
                <pre className="task-item__prompt" data-testid="task-prompt-view">
                  {task.prompt || '未设置固定 prompt。'}
                </pre>
                </details>
              </li>
            }}</TaskChapters>
          </div>
        ))}

      {launchTaskId !== null && <AgentLaunchDialog useTaskDefaultDock initialTaskId={launchTaskId} onConsoleLaunched={onConsoleLaunched} onClose={() => setLaunchTaskId(null)} />}

      {deleteTarget !== null && (
        <dialog
          ref={deleteDialog}
          className="dock-dialog task-delete-dialog"
          data-testid="task-delete-dialog"
          aria-labelledby="task-delete-question"
          onCancel={(event) => {
            event.preventDefault()
            closeDeleteDialog()
          }}
        >
          <h2 id="task-delete-question" className="dock-dialog__title">
            是否删除 Task「{deleteTarget.name}」？
          </h2>
          <div className="dock-dialog__actions">
            <NierButton data-testid="task-delete-cancel" onClick={closeDeleteDialog}>取消</NierButton>
            <NierButton variant="danger-confirm" data-testid="task-delete-confirm" onClick={() => void remove(deleteTarget)}>删除</NierButton>
          </div>
        </dialog>
      )}

      {dialog && <TaskEditor key={dialog.kind === 'edit' ? dialog.id : ''} dialog={dialog}
        options={data?.options ?? dialog.options} groups={groups}
        onClose={() => setDialog(null)}
        onSaved={(result, name) => {
          setData(result)
          setListFailure(null)
          setDialog(null)
          setFeedback({ kind: 'success', text: `${dialog.kind === 'create' ? '已创建' : '已保存'} Task：${name}` })
        }} />}
    </section>
    </BackgroundLibrary>
  )
}

const errorFields: Record<string, string> = {
  'task-name-required': 'name',
  'group-invalid': 'group',
  'invalid-task-type': 'type',
  'task-role-retired': 'type',
  'task-harness-required': 'harness',
  'task-harness-invalid': 'harness',
  'task-model-invalid': 'model',
  'task-thinking-invalid': 'thinking',
  'task-thinking-requires-default-model': 'thinking',
  'task-thinking-unsupported': 'thinking',
  'task-skill-invalid': 'skill',
  'task-suite-invalid': 'suite',
}

function TaskEditor({ dialog, options, groups, onClose, onSaved }: {
  dialog: Dialog
  options: TaskOptions
  groups: Task['group'][]
  onClose: () => void
  onSaved: (result: TaskList, name: string) => void
}) {
  const mobile = useIsMobile()
  const shell = useRef<HTMLDialogElement>(null)
  const originalGroup = dialog.kind === 'edit' ? dialog.group : null
  const [selectedGroup, setSelectedGroup] = useState(originalGroup)
  const [newGroup, setNewGroup] = useState<string | null>(null)
  const names = useMemo(() => [...new Set([...groups, selectedGroup].filter((name): name is string => name != null))].sort(), [groups, selectedGroup])
  const [draft, setDraft] = useState(() => dialog.kind === 'edit' ? dialog.initial : emptyDraft(options.harnesses[0]))
  const [docks, setDocks] = useState<DockRegistration[] | null>(null)
  const [dockError, setDockError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ field?: string; message: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    void fetchDocks().then(result => {
      if (cancelled) return
      if (result.kind === 'ok') setDocks(result.docks)
      else setDockError(result.kind === 'rejected' ? result.message : '无法读取已登记 Dock：请求没有得到可用响应。')
    })
    return () => { cancelled = true }
  }, [])

  useLayoutEffect(() => {
    const element = shell.current!
    // 手机上先读标题，避免打开编辑器时自动唤起软键盘。
    const initial = element.querySelector<HTMLElement>('h2[tabindex], #task-name')!
    initial.setAttribute('autofocus', '')
    element.showModal()
    initial.focus({ preventScroll: true })
    const detach = observeVisualViewport(element, 'task-editor', () => {
      const focused = document.activeElement
      if (focused && element.contains(focused)) focused.scrollIntoView?.({ block: 'nearest' })
    })
    return () => { detach?.(); element.close() }
  }, [])

  useLayoutEffect(() => {
    if (!error) return
    const element = shell.current!
    const field = error.field === 'group' ? element.querySelector<HTMLElement>('#task-group, #task-group-new')
      : error.field ? element.querySelector<HTMLElement>(`#task-${error.field}:enabled`) : null
    const target = field ?? element.querySelector<HTMLElement>('#task-form-error')!
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: field ? 'center' : 'start' })
  }, [error])

  const dock = draft.defaultDock && docks?.find(item => item.id === draft.defaultDock)
  const durable = draft.harness === 'pi-durable'
  const { modelUnavailable, thinkingUnavailable } = modelCompatibility(draft, options)
  const suiteState = suiteCompatibility(draft, options)
  const blockedSelection = suiteState.harnessMismatch || (durable &&
    (draft.suite != null || draft.skill !== null || modelUnavailable || thinkingUnavailable))
  const selectionErrors = [
    !options.harnesses.includes(draft.harness) && `Harness「${draft.harness}」不可用`,
    modelUnavailable && `model「${draft.model}」不可用`,
    thinkingUnavailable && `thinking「${draft.thinking}」不可用`,
    skillUnavailable(draft, options) && `Skill「${draft.skill}」不可用`,
  ].filter(Boolean)

  async function save() {
    if (saving || blockedSelection) return
    if (!draft.name.trim()) {
      setError({ field: 'name', message: '请填写 Task 显示名。' })
      return
    }
    if (newGroup !== null && (!newGroup || newGroup.trim() !== newGroup)) {
      setError({ field: 'group', message: '组名不能为空，且不能以空白开头或结尾。' })
      return
    }
    // 不发送未修改的分组，避免覆盖打开编辑器后在其他客户端做的调整。
    const group = newGroup ?? selectedGroup
    const input = group === originalGroup ? draft : { ...draft, group }
    setError(null)
    setSaving(true)
    const result = dialog.kind === 'create' ? await createTask(input) : await updateTask(dialog.id, input)
    if (result.kind === 'ok') {
      onSaved(result, draft.name)
      if (group !== originalGroup) announceGroupChange()
    } else {
      setSaving(false)
      setError({ field: result.kind === 'rejected' ? errorFields[result.code] : undefined, message: describeFailure(result, '保存') })
    }
  }

  const failure = error && <p id="task-form-error" className="dock-feedback" data-testid="task-form-error"
    data-kind="error" role="alert" tabIndex={-1}>{error.message}</p>
  const groupInput = newGroup === null ? 'task-group' : 'task-group-new'
  const title = dialog.kind === 'create' ? '新增 Task' : '编辑 Task'
  return <dialog ref={shell} className="task-editor-shell" closedby="none" aria-labelledby="task-editor-title"
    onCancel={event => event.preventDefault()}>
    <form className="dock-dialog nier-dialog task-dialog" data-testid="task-dialog"
      onSubmit={event => event.preventDefault()}
      onChange={event => {
        if (!error?.field) return
        const id = (event.target as HTMLElement).id
        if (id === `task-${error.field}` || (id === 'task-group-new' && error.field === 'group') ||
          (id === 'task-model' && error.field === 'thinking') || id === 'task-harness') setError(null)
      }}>
      <header className="task-dialog-heading">
        <svg className="task-bookmark" aria-hidden="true" viewBox="0 0 28 40" fill="currentColor">
          <path d="M0 0h28v40l-14-7-14 7Z" />
          <path d="m7 25 1-5 11-11 4 4-11 11Zm2-6 4 4m3-11 4 4" fill="none" stroke="var(--nier-raised)" strokeWidth="1.6" />
        </svg>
        <h2 id="task-editor-title" className="dock-dialog__title" tabIndex={mobile ? -1 : undefined}>{title}</h2>
        <svg className="task-ridge" aria-hidden="true" viewBox="0 0 300 52" fill="currentColor">
          <path d="m0 52 38-17 12 2 22-12 20 7 38-19 12 4 24-14 25 21 23-9 34 16 17-7 35 13v15Z" />
          <path d="m60 52 45-16 28 5 24-13 23 8 34-12 33 16 18-5 35 12v5Z" />
        </svg>
      </header>
      <div className="task-editor-fields">
        <div className="task-editor-top">
          <section className="task-defaults" aria-labelledby="task-basic-title">
            <h3 className="task-rule" id="task-basic-title">基本信息</h3>
            <div className="task-field">
              <label className="dock-form__label" htmlFor="task-name">Task 显示名</label>
              <input id="task-name" className="dock-form__input" data-testid="task-name" type="text" value={draft.name}
                title={draft.name} autoComplete="off" disabled={saving} aria-required="true"
                aria-invalid={error?.field === 'name'} aria-describedby={error?.field === 'name' ? 'task-form-error' : 'task-name-hint'}
                onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} />
              {error?.field === 'name' ? failure : <p className="task-hint" id="task-name-hint">必填，不作为 Agent 的固定名字。</p>}
            </div>
            <div className="task-field">
              <label className="dock-form__label" htmlFor={groupInput}>{newGroup === null ? '分组' : '新组名'}</label>
              <div className="task-group-controls">
                {newGroup === null ? <select id={groupInput} data-testid={groupInput} className="dock-form__input dock-form__select"
                  disabled={saving} value={selectedGroup ?? ''} title={selectedGroup ?? '未分组'}
                  onChange={event => setSelectedGroup(event.target.value || null)}>
                  <option value="">未分组</option>
                  {names.map(name => <option key={name} value={name}>组：{name}</option>)}
                </select> : <input id={groupInput} data-testid={groupInput} className="dock-form__input" autoFocus autoComplete="off"
                  disabled={saving} value={newGroup} aria-required="true" aria-invalid={error?.field === 'group'}
                  aria-describedby={error?.field === 'group' ? 'task-form-error' : 'task-group-hint'}
                  onChange={event => setNewGroup(event.target.value)} />}
                <NierButton disabled={saving} onClick={() => {
                  if (error?.field === 'group') setError(null)
                  setNewGroup(newGroup === null ? '' : null)
                }}>{newGroup === null ? '新建分组' : '取消新建'}</NierButton>
              </div>
              {error?.field === 'group' ? failure : newGroup !== null && <p className="task-hint" id="task-group-hint">区分大小写，不能有首尾空白。</p>}
            </div>
            <div className="task-field">
              <DockOptions id="task-default-dock" label="默认 Dock" docks={docks} showPath empty="未配置" missing="（未登记）"
                value={draft.defaultDock ?? ''} disabled={saving} title={dock ? dock.id + ' · ' + dock.path : draft.defaultDock ?? '未配置'}
                onChange={value => setDraft(current => ({ ...current, defaultDock: value || null }))} />
              {docks === null ? dockError ? <p className="dock-error" role="alert">{dockError}</p> : <p className="task-hint" role="status">正在读取已登记 Dock……</p>
                : <p className="task-hint">{draft.defaultDock && !dock ? `「${draft.defaultDock}」未登记，保存时仍会保留。` : '发起时预选，可临时更改。'}</p>}
            </div>
            <div className="task-field">
              <label className="dock-form__label" htmlFor="task-type">Task 类型</label>
              <select id="task-type" data-testid="task-type" className="dock-form__input dock-form__select"
                value={draft.taskType} disabled={saving} aria-invalid={error?.field === 'type'}
                aria-describedby={error?.field === 'type' ? 'task-form-error' : 'task-type-hint'}
                onChange={event => { setDraft(current => ({ ...current, taskType: event.target.value as TaskInput['taskType'] })); setNotice(null) }}>
                <option value="normal">普通（normal）</option>
                <option value="manager" disabled={!durable}>流程管理者（manager）</option>
                <option value="chief" disabled={!durable}>需求分流者（chief）</option>
              </select>
              {error?.field === 'type' ? failure : <p className="task-hint" id="task-type-hint">{durable
                ? '普通用于独立对话，chief 用于确认后的 Behavior 委派，manager 用于 Map 管理会话。'
                : '仅 pi-durable 支持 chief 和 manager。'}</p>}
            </div>
          </section>
          <CardAppearance task={{ ...draft, id: dialog.kind === 'edit' ? dialog.id : '' }}
            model={modelLabel(draft)} thinking={thinkingLabel(draft)} disabled={saving}
            onChange={cardStyle => setDraft(current => ({ ...current, cardStyle }))} />
        </div>

        <section className="task-launch-config" aria-labelledby="task-launch-config-title">
          <h3 className="task-rule" id="task-launch-config-title">发起配置</h3>
          <div className="task-selection">
            <TaskSelectionControls value={draft} options={options} prefix="task" disabled={saving} invalidField={error?.field}
              notice={notice} onNotice={setNotice} onChange={patch => setDraft(current => ({ ...current, ...patch }))} />
            {selectionErrors.length > 0 && <p className="dock-error" id="task-selection-error" data-testid="task-selection-error" role="alert">
              {selectionErrors.join('；')}。请修正选择后再保存或发起。
            </p>}
            {error?.field && ['harness', 'model', 'thinking', 'skill'].includes(error.field) && failure}
          </div>
          <div className="task-field" data-testid={suiteState.issue && !selectionErrors.length ? 'task-selection-error' : undefined}>
            <TaskSuiteControl value={draft} options={options} prefix="task" disabled={saving} invalidField={error?.field}
              onChange={suite => setDraft(current => ({ ...current, suite }))} />
            {error?.field === 'suite' && failure}
            <p className="task-hint">{durable ? 'pi-durable 不支持 Suite。' : '切换 Harness 不会自动更换 Suite。Suite 不替代初始 Skill、固定 prompt 或模型。'}</p>
          </div>
        </section>

        <div className="task-field">
          <label className="task-rule" htmlFor="task-prompt">固定 prompt（可多行、可为空）</label>
          <textarea id="task-prompt" className="dock-form__input task-prompt" data-testid="task-prompt" value={draft.prompt}
            rows={6} disabled={saving} onChange={event => setDraft(current => ({ ...current, prompt: event.target.value }))} />
        </div>
        {!error?.field && failure}
      </div>
      <div className="dock-dialog__actions">
        <NierButton data-testid="task-cancel" disabled={saving} onClick={onClose}>取消</NierButton>
        <NierButton variant="primary" data-testid="save-task" disabled={saving || blockedSelection} onClick={() => void save()}>
          {saving ? '正在保存……' : '保存'}
        </NierButton>
      </div>
    </form>
  </dialog>
}

