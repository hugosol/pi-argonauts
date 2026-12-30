import { useEffect, useRef, useState, type RefObject } from 'react'
import { EntityGroups, GroupButton } from '../app/entityGroups'
import { EntityLinkLabel } from '../app/EntityLinkLabel'
import { MobileHeader } from '../app/MobileHeader'
import { MobileSheet } from '../app/MobileSheet'
import { NierButton } from '../app/NierButton'
import { ViewTabs } from '../app/ViewTabs'
import { useIsMobile } from '../app/viewport'
import { WorkbenchHeading } from '../app/Workbench'
import { useSchedulerEditor } from './useSchedulerEditor'
import { MapCheck } from './maps/MapCheck'
import { MapGraph } from './maps/MapGraph'
import { NodePolicyIcons, nodePolicyLabel } from './maps/NodePolicyIcons'
import { FileFlow } from './maps/flow/FileFlow'
import { orderedMapNodeIds } from './maps/mapNodeOrder'
import { MapNodeDetails } from './maps/MapNodeDetails'
import { BehaviorDirectory, useBehaviorDirectory } from './behaviors/BehaviorDirectory'
import { BehaviorPreview } from './behaviors/BehaviorPreview'
import { BehaviorTargetSelect } from './behaviors/BehaviorTargetSelect'
import { RunLaunchForm } from '../workflow/launch/RunLaunchForm'
import type { ConsoleAgent } from '../controllers/agentController'
import { MapRulesEditor } from './maps/MapRulesEditor'
import { EditableTitle } from '../app/EditableTitle'
import { fetchTasks, type TaskResult } from '../controllers/taskController'
import { loadBehaviorDraft, saveBehavior, type Behavior } from '../controllers/behaviorController'
import { loadMapTitle, saveMapTitle } from '../controllers/schedulerController'
import './scheduler.css'
import './scheduler-workspace.css'
import './behaviors/behavior-workspace.css'
import type { MapTextInputs } from '../controllers/workflowController'
import { type SchedulerNavigation, createBehaviorLaunch } from './navigation'

type MapTab = { kind: 'nodes'; retainedFlow?: number } | { kind: 'flow'; focusNode?: string; generation: number }
type DraftState = { dirty: boolean; busy: boolean }

function DeleteMenu({ target, disabled, onDelete }: { target: 'Map' | 'node'; disabled: boolean; onDelete: () => void }) {
  const label = target === 'Map' ? '更多 Map 操作' : '更多节点操作'
  return <details className="scheduler-more" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
  }} onKeyDown={event => {
    if (event.key !== 'Escape') return
    event.currentTarget.open = false
    event.currentTarget.querySelector('summary')?.focus()
  }}>
    <summary aria-label={label} title={label}>···</summary>
    <NierButton variant="danger" disabled={disabled} onClick={event => {
      const menu = event.currentTarget.closest('details')!
      menu.open = false
      menu.querySelector('summary')?.focus()
      onDelete()
    }}>删除 {target}</NierButton>
  </details>
}

export function SchedulerPanel({ active, view, onViewChange, navigationGuard, onTask, onDocks, navigationRequest, onNavigateTask, onConsoleLaunched }: { onConsoleLaunched: (agent: ConsoleAgent) => void; navigationRequest?: SchedulerNavigation | null; onNavigateTask?: (id: string) => void; active: boolean; view: 'behavior' | 'map'; onViewChange: (view: 'behavior' | 'map') => void; navigationGuard?: RefObject<(() => boolean) | null>; onTask: (id?: string) => void; onDocks: () => void }) {
  const mobile = useIsMobile()
  const behaviorView = view === 'behavior'
  const editorState = useSchedulerEditor({ active, view, onViewChange })
  const { listing, behaviors, file, preview, selectedId, behaviorId, draft, editingBusy, editError, returnProblem, deleteMapTarget, deletingMap, deleteMapError,
    toggleBehaviorVisibility, changeGroup, abandonDraft, discardForNavigation, navigateDefinition, selectNode, openBehavior, beginEdit, editDraft, submitDefinition, removeSelectedNode, removeBehavior, requestMapDeletion, closeMapDeletion, removeMap, refreshAll, togglePolicy, cancelPolicy } = editorState
  const renameContext = useRef({ active, view, file, behaviorId, draft, editingBusy })
  const context = renameContext.current
  if (context.active !== active || context.view !== view || context.file !== file || context.behaviorId !== behaviorId || context.draft !== draft || context.editingBusy !== editingBusy) {
    renameContext.current = { active, view, file, behaviorId, draft, editingBusy }
  }

  async function renameBehavior(item: Behavior, name: string) {
    const owner = renameContext.current
    const current = () => renameContext.current === owner && owner.active && owner.view === 'behavior' && owner.behaviorId === item.id && !owner.draft && !owner.editingBusy
    const loaded = await loadBehaviorDraft(item.id)
    if (!current()) return
    const content = JSON.parse(loaded.content)
    if (content.name !== item.name) throw new Error('Behavior 名称已变化；请刷新后重新编辑。')
    await saveBehavior({ ...loaded, content: JSON.stringify({ ...content, name }, null, 2) })
    if (current()) refreshAll()
  }

  async function renameMap(name: string) {
    if (!file || preview?.kind !== 'ready') return
    const originalTitle = preview.map.title
    const owner = renameContext.current
    const current = () => renameContext.current === owner && owner.active && owner.view === 'map' && owner.file === file && !owner.draft && !owner.editingBusy
    const loaded = await loadMapTitle(file)
    if (!current()) return
    if (loaded.title !== originalTitle) throw new Error('Map 名称已变化；请刷新后重新编辑。')
    await saveMapTitle(file, { title: name, revision: loaded.revision })
    if (current()) refreshAll()
  }

  const [mapTab, setMapTab] = useState<MapTab>({ kind: 'nodes' })
  const flowView = mapTab.kind === 'flow'
  const mapTitle = useRef<DraftState>(null)
  const mapRules = useRef<DraftState>(null)
  const [launch, setLaunch] = useState<{ key: number; parameters?: MapTextInputs } | null>(null)
  useEffect(() => {
    if (preview?.kind === 'error') setLaunch(null)
  }, [preview?.kind])
  const [rulesOpen, setRulesOpen] = useState(false)
  const [taskLookup, setTaskLookup] = useState<TaskResult | null>(null)
  const handledNavigation = useRef<typeof navigationRequest>(null)
  const focusDestination = useRef(false)
  useEffect(() => {
    if (!active || !navigationRequest || handledNavigation.current === navigationRequest) return
    handledNavigation.current = navigationRequest
    followDefinition(navigationRequest)
  }, [active, navigationRequest])
  useEffect(() => {
    if (!active || !behaviorView) return
    let cancelled = false
    setTaskLookup(null)
    void fetchTasks().then(result => { if (!cancelled) setTaskLookup(result) })
    return () => { cancelled = true }
  }, [active, behaviorView])
  const [directoryOpen, setDirectoryOpen] = useState(false)
  useEffect(() => { if (mobile) setDirectoryOpen(false) }, [mobile, active, behaviorView])
  const inspector = useRef<HTMLElement>(null)
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const [filter, setFilter] = useState('')
  const [mapGroup, setMapGroup] = useState('all')
  const behaviorDirectory = useBehaviorDirectory()
  const behaviorDrawer = useRef<HTMLElement>(null)
  const behaviorListPosition = useRef({ top: 0, button: null as HTMLButtonElement | null })
  const deleteMapDialog = useRef<HTMLDialogElement>(null)
  const cancelMapDeletion = useRef<HTMLButtonElement>(null)
  const directoryHeading = useRef<HTMLHeadingElement>(null)
  const schedulerRoot = useRef<HTMLElement>(null)
  const behaviorHeading = useRef<HTMLHeadingElement>(null)
  const nodeButtons = useRef(new Map<string, HTMLButtonElement>())
  const previousDeleteTarget = useRef<string | null>(null)
  useEffect(() => {
    if (navigationGuard) navigationGuard.current = () => {
      if (mobile && !behaviorView && !canLeaveMap()) return false
      if (!abandonDraft()) return false
      if (mobile) setRulesOpen(false)
      return true
    }
    return () => { if (navigationGuard) navigationGuard.current = null }
  })
  useEffect(() => {
    const element = deleteMapDialog.current
    if (deleteMapTarget !== null && element !== null) {
      element.showModal()
      cancelMapDeletion.current?.focus()
    } else if (previousDeleteTarget.current !== null && file === null) {
      setLaunch(null)
      if (mobile) schedulerRoot.current?.querySelector<HTMLElement>('.scheduler-directory')?.focus()
      else directoryHeading.current?.focus()
    }
    previousDeleteTarget.current = deleteMapTarget
    return () => element?.close()
  }, [deleteMapTarget, file, mobile])

  const behaviorDetailOpen = behaviorId !== null || draft !== null
  const editingBehavior = draft?.kind === 'Behavior'
  useEffect(() => {
    if (!active || !behaviorView || !behaviorDetailOpen || !behaviorDrawer.current) return
    behaviorDrawer.current.scrollTop = 0
    if ((mobile && editingBehavior) || schedulerRoot.current?.contains(document.activeElement) || document.activeElement === document.body) {
      behaviorDrawer.current.focus({ preventScroll: true })
      const button = behaviorListPosition.current.button
      if (!button?.getClientRects().length) behaviorDrawer.current.scrollIntoView?.({ block: 'start' })
      else if (!editingBehavior) button.scrollIntoView({ block: 'nearest' })
      else behaviorDrawer.current.scrollIntoView({ block: 'nearest' })
    }
  }, [active, behaviorView, behaviorDetailOpen, behaviorId, editingBehavior, mobile])

  const editingNode = draft?.kind === 'node' && !draft.quick
  useEffect(() => {
    if (!active || behaviorView) return
    if (editingNode) editorHeading.current?.focus()
    else if (selectedId !== null && !flowView && document.activeElement?.id !== 'scheduler-tab-nodes' && window.matchMedia('(max-width: 1100px)').matches) inspector.current?.focus()
  }, [editingNode, selectedId, active, behaviorView, flowView])

  const behavior = behaviors.kind === 'ready' ? behaviors.behaviors.find((item) => item.id === behaviorId) : undefined
  const behaviorProblem = behaviors.kind === 'ready' ? behaviors.problems?.find((item) => item.behavior_id === behaviorId) : undefined
  const map = preview?.kind === 'ready' ? preview.map : null
  const nodeOpen = !flowView && (selectedId !== null || draft?.kind === 'node')
  const busy = listing.kind === 'loading' || behaviors.kind === 'loading' || preview?.kind === 'loading'
  const showDirectory = !behaviorView && (!mobile || !file || directoryOpen)
  const mapGroups = showDirectory && listing.kind === 'ready' ? [...new Set(Object.values(listing.groups ?? {}))].sort() : []
  const visibleFiles = showDirectory && listing.kind === 'ready'
    ? listing.files.filter((name) => (mapGroup === 'all' || (mapGroup === 'ungrouped' ? listing.groups?.[name] == null : listing.groups?.[name] === mapGroup.slice(6)))
      && `${listing.titles?.[name] ?? ''} ${name} ${listing.groups?.[name] ?? '未分组'}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase())) : []
  useEffect(() => {
    if (!active || !focusDestination.current || busy) return
    const destination = behaviorView ? '[aria-label="Behavior 预览"]' : '[aria-label="Map 预览"]'
    const target = schedulerRoot.current?.querySelector<HTMLElement>(mobile ? destination : destination + ' h3')
    if (target) { target.tabIndex = -1; target.focus(); focusDestination.current = false }
  }, [active, behaviorView, behaviorId, file, busy, mobile])

  function returnToBehaviorList() {
    if (!abandonDraft()) return
    openBehavior(null)
    requestAnimationFrame(() => {
      const { button } = behaviorListPosition.current
      const destination = button?.isConnected ? button : mobile
        ? schedulerRoot.current?.querySelector<HTMLElement>('.scheduler-behavior-directory')
        : behaviorHeading.current
      destination?.focus({ preventScroll: true })
      window.scrollTo({ top: behaviorListPosition.current.top })
    })
  }
  const behaviorProblems: Record<string, string> = Object.create(null)
  if (map && behaviors.kind === 'ready') {
    const available = new Set(behaviors.behaviors.map((behavior) => behavior.id))
    for (const [id, node] of Object.entries(map.nodes)) {
      const problem = behaviors.problems?.find((problem) => problem.behavior_id === node.behavior_id)
      if (problem) behaviorProblems[id] = `共享 Behavior ${node.behavior_id}：${problem.message}`
      else if (!available.has(node.behavior_id)) behaviorProblems[id] = `缺失共享 Behavior：${node.behavior_id}`
    }
  }

  function canLeaveMap() {
    if (mapTitle.current?.busy || mapRules.current?.busy) return false
    return !(mapTitle.current?.dirty || mapRules.current?.dirty) || window.confirm('放弃尚未保存的 Map 修改？')
  }

  function selectMapTab(next: MapTab['kind'], focusNode?: string) {
    if (next === mapTab.kind || preview?.kind !== 'ready') return
    if (next === 'flow') {
      if (!canLeaveMap() || !abandonDraft()) {
        if (document.activeElement?.id === 'scheduler-tab-flow') document.getElementById('scheduler-tab-nodes')?.focus()
        return
      }
      setRulesOpen(false)
      setMapTab({ kind: 'flow', focusNode, generation: preview.generation })
    } else {
      setMapTab({ kind: 'nodes', retainedFlow: preview.generation })
    }
    document.getElementById(`scheduler-tab-${next}`)?.focus()
  }

  function selectFile(name: string) {
    if (mobile) {
      setDirectoryOpen(false)
      if (file === name || !canLeaveMap()) return
    }
    if (editorState.selectFile(name)) {
      focusDestination.current = mobile
      setLaunch(null); setRulesOpen(false); setDirectoryOpen(false)
    }
  }

  function followDefinition(target: SchedulerNavigation) {
    if (mobile && !behaviorView && !canLeaveMap()) return
    if (!discardForNavigation()) return
    const parameters = target.kind === 'map' ? target.parameters : undefined
    setLaunch(previous => parameters ? { key: (previous?.key ?? 0) + 1, parameters } : null)
    setRulesOpen(false); setDirectoryOpen(false)
    if (target.kind === 'behavior') behaviorDirectory.reset()
    else { setFilter(''); setMapGroup('all') }
    focusDestination.current = true
    navigateDefinition(target)
  }

  function targetLink(item: Behavior) {
    if (item.script != null) return <span className="scheduler-target">TypeScript 脚本：{item.script}；仅在 Map 节点执行，不发起 Agent。</span>
    const mapTarget = item.map_file != null
    const id = mapTarget ? item.map_file : item.task_id
    if (!id) return <span className="scheduler-target">执行目标：未绑定</span>
    const ready = mapTarget ? listing.kind === 'ready' : taskLookup?.kind === 'ok'
    const name = mapTarget
      ? listing.kind === 'ready' && listing.files.includes(id) ? listing.titles?.[id] || id : null
      : taskLookup?.kind === 'ok' ? taskLookup.tasks.find(task => task.id === id)?.name : null
    const loading = mapTarget ? listing.kind === 'loading' : taskLookup === null
    const label = name ?? (loading ? '正在读取…' : ready ? `目标不存在（${id}）` : '读取失败')
    const destination = `${mapTarget ? 'Scheduler / Map' : 'Task'}：${label}`
    return <button type="button" className="scheduler-target" title={`打开 ${destination}`} aria-label={`打开 ${destination}`} disabled={editingBusy || !ready || name == null || (!mapTarget && !onNavigateTask)} onClick={() => {
      if (mapTarget) followDefinition({ kind: 'map', id })
      else if (discardForNavigation()) { setLaunch(null); setRulesOpen(false); onNavigateTask?.(id) }
    }}><EntityLinkLabel kind={mapTarget ? 'map' : 'task'} name={label} /></button>
  }

  function associatedBehavior(name: string) {
    const matches = behaviors.kind === 'ready' ? behaviors.behaviors.filter(item => item.map_file === name) : []
    if (behaviors.kind === 'ready' && !matches.length) return <button type="button" className="scheduler-associated-behavior"
      title="为此 Map 创建 Behavior" aria-label="无关联 Behavior" disabled={editingBusy || rulesOpen || draft !== null}
      onClick={() => followDefinition(createBehaviorLaunch('map', name))}><EntityLinkLabel kind="behavior" name="无关联 Behavior" /></button>
    const label = behaviors.kind !== 'ready' ? behaviors.kind === 'loading' ? '正在读取 Behavior…' : 'Behavior 读取失败'
      : matches.length > 1 ? '关联冲突' : matches[0].name
    return <button type="button" className="scheduler-associated-behavior" title={matches.length === 1 ? `打开 Behavior：${label}` : label} aria-label={matches.length === 1 ? `打开 Behavior：${label}` : label} disabled={editingBusy || matches.length !== 1} onClick={() => followDefinition({ kind: 'behavior', id: matches[0].id })}><EntityLinkLabel kind="behavior" name={label} /></button>
  }

  function selectRelatedNode(id: string) {
    selectNode(id)
    if (!window.matchMedia('(max-width: 1100px)').matches) nodeButtons.current.get(id)?.focus()
  }

  function closeNode() {
    if (!abandonDraft()) return
    const id = selectedId
    selectNode(null)
    requestAnimationFrame(() => { if (id) nodeButtons.current.get(id)?.focus() })
  }

  const editor = draft && !draft.quick && <form className="scheduler-editor" aria-label={draft.kind === 'node' ? 'node 编辑' : 'Behavior 编辑'} onFocusCapture={event => {
    if (event.target.matches('input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible, .scheduler-node-content button:focus-visible')) {
      event.target.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    }
  }} onSubmit={(event) => { event.preventDefault(); void submitDefinition() }}>
    <div className="scheduler-section-heading"><h3 ref={editorHeading} tabIndex={-1}>{draft.create ? '新增' : '修改'}{draft.kind === 'node' ? ' node' : ' Behavior'}</h3><span>保存后生效</span></div>
    {draft.kind === 'Behavior' && <label>Behavior ID<input value={draft.id} readOnly={!draft.create} disabled={editingBusy} onChange={(event) => editDraft({ id: event.target.value })} /></label>}
    {draft.kind === 'node' && map && draft.settings && <MapNodeDetails key={`${draft.file}:${draft.initialId}`} map={map} nodeId={draft.id} catalog={behaviors.kind === 'ready' ? behaviors : undefined} onSelect={selectRelatedNode} edit={{ content: draft.content, settings: draft.settings, create: draft.create, disabled: editingBusy, onContentChange: content => editDraft({ content }), onSettingsChange: settings => editDraft({ settings }), onIdChange: id => editDraft({ id }) }} />}
    <details className="scheduler-format-help"><summary>字段格式与保存约束</summary><p>内容不含顶层 id；身份由独立 ID 决定。保存期间请勿用外部编辑器修改定义。</p>
    <p>{draft.kind === 'node' ? 'node ID 独立填写。dock、auto_approved、auto_close、end_node 使用独立控件。内容 JSON 必填 title、behavior_id、input_message（字符串，可为空）和 blocked_by（前置节点 ID 数组）。Task 型 Behavior 只能绑定 Pi 或 OMP 的普通 Task 才能用作节点。inputs 把本地输入名映射到变量，例如 {"draft":"document"}。outputs 把新成果名映射到变量，例如 {"summary":"review_summary"}。原地修改无需再声明成果。子 Map 使用它的公开名。文件交接不改变 blocked_by。保存后可点击「检查」核对变量与依赖。' : 'Behavior 必须填写 name、when、description、input_rule、output_rule；四个说明字段允许空文本。可未绑定，或只填写 task_id（普通 Task 或 pi-durable chief）、map_file（Map 文件名）与 script（scripts 目录内相对 .ts 路径）之一，三者互斥。Map 型调用节点填写 manager_task_id（manager Task）；Behavior 不固化 manager。脚本使用命名文件材料，node.input_message 可为空，不绑定普通 Task 或 manager Task；仅允许自动批准、成功后自动报告、无自动关闭。不复制 Task、Map 或 Agent。'} 不支持 schema_version 或旧格式字段。</p></details>
    {draft.kind === 'Behavior' && <BehaviorTargetSelect content={draft.content} disabled={editingBusy} onChange={content => editDraft({ content })} />}
    {draft.kind === 'Behavior' && <><label htmlFor="definition-content-json">Behavior 内容 JSON</label><textarea id="definition-content-json" aria-label="Behavior 内容 JSON" spellCheck={false} value={draft.content} disabled={editingBusy} onChange={(event) => editDraft({ content: event.target.value })} /></>}
    <div className="scheduler-actions work-actions">
      <NierButton type="submit" variant="primary" disabled={editingBusy}>保存 {draft.kind}</NierButton>
      <NierButton disabled={editingBusy} onClick={abandonDraft}>{draft.kind === 'Behavior' ? '取消编辑' : '放弃编辑'}</NierButton>
      {!mobile && draft.kind === 'node' && <NierButton disabled={editingBusy} onClick={closeNode}>返回 Map</NierButton>}
    </div>
  </form>

  const refreshButton = <NierButton variant="quiet" disabled={busy || editingBusy} onClick={() => {
    if (mobile && !behaviorView) {
      if (!canLeaveMap()) return
      setRulesOpen(false)
    }
    refreshAll()
  }}>刷新全部</NierButton>

  const deleteBehavior = behavior && !behaviorProblem && !draft && <NierButton variant="danger" className="work-delete" disabled={editingBusy} onClick={() => void removeBehavior()}>删除 Behavior</NierButton>
  const behaviorActions = behaviorView && <>
    {!draft && <NierButton variant={behaviorDetailOpen ? 'secondary' : 'primary'} disabled={editingBusy} onClick={() => void beginEdit(null)}>新增 Behavior</NierButton>}
    {refreshButton}
    {mobile && deleteBehavior}
  </>

  const launchMap = map && !draft && <NierButton variant="primary" className="scheduler-execution-button" aria-haspopup="dialog" disabled={editingBusy || rulesOpen} onClick={() => setLaunch({ key: 0 })}>发起 Map</NierButton>
  const addNode = !draft && <NierButton aria-label="新增 node" variant="quiet" disabled={editingBusy || rulesOpen} onClick={() => void beginEdit(null, 'node')}>＋ 新增节点</NierButton>
  const editRules = map && <NierButton variant="quiet" aria-label="编辑 Map 公开规则" disabled={editingBusy || rulesOpen} onClick={() => {
    setRulesOpen(true)
    if (mobile) requestAnimationFrame(() => {
      const heading = schedulerRoot.current?.querySelector<HTMLElement>('[aria-label="Map 公开规则"] h3')
      if (heading) { heading.tabIndex = -1; heading.focus() }
    })
  }}>编辑规则</NierButton>
  const cannotDeleteMap = editingBusy || deletingMap || rulesOpen
  const mapActions = file && <div className="work-actions scheduler-map-actions" role="group" aria-label="Map 操作">
    {map && !flowView && <GroupButton name={map.title} group={map.group} names={listing.kind === 'ready' ? Object.values(listing.groups ?? {}) : []} disabled={editingBusy} onSave={group => changeGroup('maps', file, group)} />}
    {!draft && <>
      {!editingBusy && !rulesOpen && <MapCheck key={file} file={file} />}
      {!mobile && !flowView && <>
        {editRules}
        <DeleteMenu target="Map" disabled={cannotDeleteMap} onDelete={requestMapDeletion} />
      </>}
      {!mobile && launchMap}
    </>}
  </div>

  const mapDirectory = showDirectory && <aside id="scheduler-map-directory" className="scheduler-directory" aria-label="Map 文件目录" tabIndex={mobile ? -1 : undefined}>
    {!mobile && <div className="scheduler-section-heading scheduler-directory-heading work-actions"><h3 ref={directoryHeading} tabIndex={-1}>Map 目录</h3>{listing.kind === 'ready' && <span>{listing.files.length} 个文件</span>}{refreshButton}</div>}
    <div className="work-filters">
      <label>筛选 Map<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="名称、文件名或组名" /></label>
      <label>分组<select value={mapGroup} onChange={event => setMapGroup(event.target.value)}>
        <option value="all">全部分组</option>
        <option value="ungrouped">未分组</option>
        {mapGroups.map(name => <option key={name} value={'group:' + name}>{name}</option>)}
        {mapGroup.startsWith('group:') && !mapGroups.includes(mapGroup.slice(6)) && <option value={mapGroup}>{mapGroup.slice(6)}（已无 Map）</option>}
      </select></label>
    </div>
    {listing.kind === 'loading' && <p>正在读取 Map 目录……</p>}
    {listing.kind === 'error' && <p role="alert" data-testid="scheduler-error">{listing.message}</p>}
    {listing.kind === 'ready' && (listing.files.length === 0
      ? <p data-testid="scheduler-empty">此目录没有 Map JSON 文件。</p>
      : <>
        <div className="scheduler-map-list-meta"><p className="scheduler-filter-count" role="status">显示 {visibleFiles.length} / {listing.files.length} 个 Map</p>{(filter || mapGroup !== 'all') && <button type="button" onClick={() => { setFilter(''); setMapGroup('all') }}>清除筛选</button>}</div>
        {visibleFiles.length === 0 && <p>没有匹配的 Map 文件。清除筛选可查看全部。</p>}
        <div data-testid="scheduler-map-list"><EntityGroups items={visibleFiles} groupOf={name => listing.groups?.[name]} listClass="work-options scheduler-map-list">{(name) => <li key={name}>
          <button type="button" className="work-option" data-map-file={name} aria-pressed={file === name} onClick={() => selectFile(name)}>{listing.titles?.[name]?.trim() ? listing.titles[name] : name}</button>
        </li>}</EntityGroups></div>
      </>)}
  </aside>

  return <section ref={schedulerRoot} className={`workbench scheduler${!behaviorView ? ' scheduler-workspace' : ''}`} aria-label={behaviorView ? 'Behavior 目录' : 'Map 目录'} data-node-open={nodeOpen ? 'true' : undefined} data-directory-open={directoryOpen || file === null ? 'true' : undefined}>
    {mobile && (behaviorView ? <MobileHeader title={editingBehavior && draft.create ? 'Behavior' : behavior?.name || behaviorId || 'Behavior'}
      back={behaviorDetailOpen ? { label: '← 返回 Behavior 列表', disabled: editingBusy, onClick: returnToBehaviorList } : undefined}
      more={behaviorActions} /> : <MobileHeader title={map?.title || file || 'Scheduler'}
      back={nodeOpen ? { label: editingNode ? '返回 Map' : '关闭节点详情', disabled: editingBusy, onClick: closeNode } : undefined}
      switcher={file ? { label: 'Map 目录', expanded: directoryOpen, onClick: () => setDirectoryOpen(true) } : undefined}
      primary={launchMap} more={<>
        {refreshButton}
        {file && !nodeOpen && !flowView && !draft && <>
          {map && addNode}
          {editRules}
          <NierButton variant="danger" disabled={cannotDeleteMap} onClick={requestMapDeletion}>删除 Map</NierButton>
        </>}
      </>} />)}
    {!mobile && !behaviorView && <WorkbenchHeading title="Scheduler" description="Map 定义与节点编排。">
      <NierButton className="scheduler-directory-toggle" aria-expanded={directoryOpen || file === null} aria-controls="scheduler-map-directory" onClick={() => setDirectoryOpen(value => !value)}>Map 目录</NierButton>
    </WorkbenchHeading>}
    {(listing.kind === 'loading' || behaviors.kind === 'loading') && <p role="status">正在读取工作定义……</p>}
    <div className="scheduler-notices">
      {returnProblem && <p role="alert">{returnProblem}</p>}
      {behaviors.kind === 'loading' && <p>正在读取共享 Behavior 目录……</p>}
      {behaviors.kind === 'error' && <p role="alert" data-testid="scheduler-behavior-error">{behaviors.message}</p>}
      {!behaviorView && behaviors.kind === 'ready' && behaviors.behaviors.length === 0 && !behaviors.problems?.length && <p data-testid="scheduler-behavior-empty">共享 Behavior 目录没有 Behavior JSON 文件。</p>}
      {(Object.keys(behaviorProblems).length > 0 || (behaviors.kind === 'ready' && !!behaviors.problems?.length)) && <section aria-label="Behavior 问题" className="scheduler-problems">
        <h3>Behavior 问题</h3><ul>
          {behaviors.kind === 'ready' && behaviors.problems?.map((problem, index) => <li key={`file-${index}`}>{problem.message}</li>)}
          {Object.entries(behaviorProblems).map(([id, message]) => <li key={id}>node {id}：{message}</li>)}
        </ul>
      </section>}
    </div>
    {behaviorView ? <div className="scheduler-behavior-page" data-detail-open={behaviorDetailOpen}>
      {!behaviorDetailOpen && editError && <p role="alert">{editError}</p>}
      <div className="scheduler-behavior-layout">
        <BehaviorDirectory directory={behaviorDirectory} headingRef={behaviorHeading} actions={!mobile && behaviorActions} selected={behaviorId} disabled={editingBusy}
          behaviors={behaviors.kind === 'ready' ? behaviors.behaviors : undefined}
          showEmpty={behaviors.kind === 'ready' && !behaviors.behaviors.length && !behaviors.problems?.length}
          onSelect={(id, button) => {
            behaviorListPosition.current = { top: window.scrollY, button }
            openBehavior(id)
          }} />
        {behaviorDetailOpen && <aside ref={behaviorDrawer} className="work-detail scheduler-behavior-main" aria-label="Behavior 详情" tabIndex={-1}
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !editingBusy && event.target instanceof Element && !event.target.closest('dialog')) returnToBehaviorList()
          }}>
          {!mobile && <div className="behavior-drawer-bar">
            <NierButton className="scheduler-behavior-back" variant="quiet" aria-label="← 返回 Behavior 列表" title="返回 Behavior 列表" disabled={editingBusy} onClick={returnToBehaviorList}>×</NierButton>
          </div>}
          {editError && <p role="alert">{editError}</p>}
          {draft ? editor : <section aria-label="Behavior 预览" className="scheduler-details">
            {behaviors.kind === 'ready' && (behaviorProblem
              ? <p role="alert">共享 Behavior {behaviorId}：{behaviorProblem.message}</p>
              : behavior ? <BehaviorPreview key={behavior.id} behavior={behavior} target={targetLink(behavior)} active={active} disabled={editingBusy}
                onToggleVisibility={toggleBehaviorVisibility} onRename={name => renameBehavior(behavior, name)}
                groupControl={<GroupButton name={behavior.name} group={behavior.group} names={behaviors.behaviors.map(item => item.group)} disabled={editingBusy} onSave={group => changeGroup('behaviors', behavior.id, group)} />}
                actions={<>
                  {!mobile && deleteBehavior}
                  <NierButton variant="primary" disabled={editingBusy} onClick={() => void beginEdit(behavior.id)}>编辑 Behavior</NierButton>
                </>} /> : <p role="alert">缺失共享 Behavior：{behaviorId}</p>)}
          </section>}
        </aside>}
      </div>
    </div> : <div className="scheduler-layout">
      {mobile && file ? active && directoryOpen && <MobileSheet title="Map 目录" storageKey="scheduler-map-directory-fullscreen" onClose={() => setDirectoryOpen(false)}>
        {mapDirectory}
      </MobileSheet> : mapDirectory}
      <div className="scheduler-main">
        {editError && <p role="alert">{editError}</p>}
        {editingNode && !map && editor}
        {!map && mapActions}
        {launch && file && <RunLaunchForm key={launch.key} file={file} map={map ?? undefined} initialParameters={launch.parameters} active={active && !!map && !draft}
          onConsoleLaunched={onConsoleLaunched} onClose={() => setLaunch(null)}
          onNode={id => { setLaunch(null); selectMapTab('nodes'); selectNode(id); void beginEdit(id, 'node') }}
          onBehavior={id => { setLaunch(null); openBehavior(id); if (behaviors.kind === 'ready' && behaviors.behaviors.some(behavior => behavior.id === id)) void beginEdit(id, 'Behavior') }}
          onTask={onTask} onDocks={onDocks} />}
        {!mobile && file === null && <div className="scheduler-placeholder"><h3>选择一个 Map</h3><p>从目录中选择文件，阅读节点定义与前置依赖。</p></div>}
        {preview?.kind === 'loading' && <p role="status" className="scheduler-placeholder">正在读取 Map……</p>}
        {preview?.kind === 'error' && <div className="scheduler-placeholder">{!mobile && <h3 className="scheduler-text">{file}</h3>}<p role="alert">{preview.message}</p><p>可选择其他 Map；修复文件后点击刷新全部。</p></div>}
        {map && <section key={`preview:${file}`} aria-label="Map 预览" className="scheduler-map-workbench">
          <header className="scheduler-map-heading">
            <div className="scheduler-map-identity"><EditableTitle key={file} value={map.title} label="Map 显示名称" heading="h3" className="scheduler-text" active={active && !behaviorView && !draft} disabled={flowView || editingBusy || draft !== null} draftState={mapTitle} onSave={renameMap} />
              <div className="scheduler-map-association"><span className="scheduler-filename">{file}</span>{file && associatedBehavior(file)}</div>
            </div>
            {mapActions}
            {map.description && <p className="scheduler-text scheduler-map-description">{map.description}</p>}
          </header>
          {rulesOpen && file && !draft && <MapRulesEditor key={file} file={file} draftState={mapRules} onClose={() => setRulesOpen(false)} onSaved={() => { setRulesOpen(false); refreshAll() }} />}
          <ViewTabs label="Map 视图" className="scheduler-map-tabs">
            {(['nodes', 'flow'] as const).map(tab => <button key={tab} type="button" role="tab" id={`scheduler-tab-${tab}`}
              aria-selected={mapTab.kind === tab} aria-controls={`scheduler-panel-${tab}`} tabIndex={mapTab.kind === tab ? 0 : -1}
              // Keep the title input focused until the discard decision, before its blur cancels editing.
              onMouseDown={event => { if (mapTitle.current?.dirty) event.preventDefault() }}
              onClick={() => selectMapTab(tab)}>{tab === 'nodes' ? '节点视图' : '文件流转'}</button>)}
          </ViewTabs>
          <div role="tabpanel" id="scheduler-panel-nodes" aria-labelledby="scheduler-tab-nodes" hidden={flowView} className="scheduler-reading">
            <MapGraph map={map} selectedId={selectedId} onSelect={selectNode} behaviorProblems={behaviorProblems} />
            <div className="scheduler-outline">
              <div className="scheduler-section-heading"><h4>节点列表 · {Object.keys(map.nodes).length}</h4>
                {!mobile && addNode}</div>
              <section aria-label="节点列表">
              {Object.keys(map.nodes).length === 0 && <p>此 Map 没有 node。</p>}
              <ul className="work-options scheduler-node-list">{orderedMapNodeIds(map).map(id => {
                const node = map.nodes[id]
                return <li key={id}>
                <button type="button" className="work-option" ref={(element) => { if (element) nodeButtons.current.set(id, element); else nodeButtons.current.delete(id) }}
                  aria-label={`${node.title} ${id}`} aria-description={nodePolicyLabel(node)} aria-pressed={selectedId === id} onClick={() => selectNode(id)}>
                  <span className="scheduler-node-summary"><strong>{node.title}</strong><span className="scheduler-node-id">{id}</span>
                    {behaviorProblems[id] && <span className="scheduler-node-warning">{behaviorProblems[id]}</span>}
                  </span><NodePolicyIcons node={node} />
                </button>
              </li>})}</ul>
              </section>
            </div>
            <aside className="scheduler-inspector" ref={inspector} tabIndex={-1} aria-label="节点检查器">
              {editingNode ? editor : selectedId !== null && Object.hasOwn(map.nodes, selectedId) ?
                <MapNodeDetails key={`${file}:${selectedId}`} map={map} nodeId={selectedId} onSelect={selectRelatedNode} catalog={behaviors.kind === 'ready' ? behaviors : undefined}
                  quick={{ settings: draft?.settings ?? undefined, busy: editingBusy || rulesOpen, onToggle: togglePolicy, onSave: submitDefinition, onCancel: cancelPolicy }}
                  onFlow={() => selectMapTab('flow', selectedId)}
                  actions={(!mobile || !draft) && <div className="work-actions scheduler-node-actions">
                    {!draft && <>
                      <NierButton variant="quiet" aria-label="修改 node" disabled={editingBusy || rulesOpen} onClick={() => void beginEdit(selectedId, 'node')}>编辑</NierButton>
                      <DeleteMenu target="node" disabled={editingBusy || rulesOpen} onDelete={removeSelectedNode} />
                    </>}
                    {!mobile && <NierButton variant="quiet" disabled={editingBusy} aria-label="关闭节点详情" title="返回 Map" onClick={closeNode}>×</NierButton>}
                  </div>} />
                : <div className="scheduler-placeholder">选择节点，查看输入消息和固定指示</div>}
            </aside>
          </div>
          <div role="tabpanel" id="scheduler-panel-flow" aria-labelledby="scheduler-tab-flow" hidden={!flowView}>
            {preview?.kind === 'ready' && file && behaviors.kind === 'ready' && (mapTab.kind === 'flow' || mapTab.retainedFlow === preview.generation) &&
              <FileFlow key={preview.generation} file={file} map={map} catalog={behaviors}
                focusNode={mapTab.kind === 'flow' && mapTab.generation === preview.generation ? mapTab.focusNode : undefined} />}
            {behaviors.kind === 'error' && <p role="alert">共享 Behavior 目录读取失败，无法显示文件流转。请刷新全部。</p>}
          </div>
        </section>}
      </div>
    </div>}
    {deleteMapTarget !== null && <dialog ref={deleteMapDialog} className="dock-dialog scheduler-map-delete-dialog" data-testid="scheduler-map-delete-dialog"
      aria-modal="true" aria-labelledby="scheduler-map-delete-title" aria-describedby="scheduler-map-delete-description" aria-busy={deletingMap}
      onCancel={(event) => { event.preventDefault(); closeMapDeletion() }}>
      <h2 id="scheduler-map-delete-title" className="dock-dialog__title">删除 Map「{deleteMapTarget}」？</h2>
      <div id="scheduler-map-delete-description" className="dock-dialog__hint">
        <p>只删除此 Map 定义，不能撤销。关联 Run 及其冻结图仍可在 workflow 查看。</p>
        <p>不会停止 Agent，也不会删除共享 Behavior、Task、对话历史或工作文件。</p>
      </div>
      {deleteMapError && <p role="alert">{deleteMapError}</p>}
      {deletingMap && <p role="status">正在删除，请勿重复提交……</p>}
      <div className="dock-dialog__actions">
        <NierButton variant="danger-confirm" disabled={deletingMap} onClick={() => void removeMap()}>删除 Map</NierButton>
        <NierButton ref={cancelMapDeletion} autoFocus disabled={deletingMap} onClick={closeMapDeletion}>取消</NierButton>
      </div>
    </dialog>}
  </section>
}
