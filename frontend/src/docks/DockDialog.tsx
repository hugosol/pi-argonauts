import { useEffect, useRef, useState, type FormEvent } from 'react'
import { NierButton } from '../app/NierButton'
import {
  createDock,
  createWorktree,
  deleteWorktree,
  describeDockFailure,
  fetchDocks,
  registerDock,
  saveDockGroup,
  saveWorktreeSource,
  unregisterDock,
  type DockList,
  type DockGroup,
  type DockStyle,
  type DockTarget,
  dockStyles,
  writeDockGroup,
  deleteDockGroup,
  type DockRegistration,
  type DockResult,
} from '../controllers/dockController'
import type { SourceCandidate, DockSummary } from '../controllers/dockGitController'
import { GroupMark, DockIcon } from './DockArt'
import { dockDisplayName } from './dockDisplay'
import { dockSections } from './dockGroups'

export type DockAction =
  | { kind: 'register'; group?: DockRegistration['group']; fromEmpty?: boolean }
  | { kind: 'create'; parent?: string; group?: DockRegistration['group']; fromEmpty?: boolean }
  | { kind: 'new-group' }
  | { kind: 'manage-group'; group: DockGroup }
  | { kind: 'membership'; target: DockRegistration }
  | { kind: 'worktree'; source: DockRegistration; parent: string }
  | { kind: 'source'; target: Pick<DockRegistration, 'id' | 'sourceDockId'>; candidates: SourceCandidate[] }
  | { kind: 'remove'; target: DockRegistration; linked: boolean }

type Props = {
  action: DockAction
  list: DockList | null
  summaries: ReadonlyMap<string, DockSummary>
  refreshing: boolean
  listFailure: string | null
  onStale: () => void
  onAction: (action: DockAction) => void
  onClose: () => void
  onDone: (list: DockList, message: string, locateId?: string) => void
}

function GroupChoices({ list }: { list: DockList }) {
  // The registry decoder puts named groups in display order, including empty ones.
  const options = list.groups.map(item => <option key={item.id} value={item.id}>组：{item.name}</option>)
  options.splice(list.groupOrder.indexOf(null), 0, <option key="" value="">未分组</option>)
  return options
}

function GroupPatterns({ name, groups, style, onChange, disabled, creating = false }: {
  name: string
  groups: DockGroup[]
  style?: DockStyle
  onChange: (style: DockStyle) => void
  disabled: boolean
  creating?: boolean
}) {
  const selected = style ?? dockStyles.find(key => !groups.some(item => item.style === key))
    ?? dockStyles[groups.length % dockStyles.length]
  return <>
    <fieldset className="dock-patterns" disabled={disabled}>
      <legend>{creating ? '新分组纹样' : '分组纹样'}</legend>
      {dockStyles.map((key, index) => <label key={key}>
        <input type="radio" name="pattern" aria-label={'纹样 ' + (index + 1)} value={key} checked={selected === key} onChange={() => onChange(key)} />
        <GroupMark style={key} />
      </label>)}
    </fieldset>
    <div className="dock-group__preview" aria-hidden="true"><GroupMark style={selected} />{name || '分组名称'}</div>
  </>
}

function worktreePreview(source: DockRegistration, parent: string, branch: string) {
  const id = `${source.id.replace(/[\\/]+$/, '')}-${branch.replaceAll('/', '-')}`
  const separator = parent.includes('\\') ? '\\' : '/'
  return { id, path: `${parent.replace(/[\\/]+$/, '')}${separator}${dockDisplayName(id)}` }
}

export function DockDialog({ action, list, onAction, onClose, onDone, summaries, refreshing, listFailure, onStale }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [dockId, setDockId] = useState(action.kind === 'source' ? action.target.sourceDockId ?? '' : '')
  const [value, setValue] = useState('')
  const [group, setGroup] = useState('group' in action ? action.group?.name ?? '' : '')
  // Resolve the draft against the choices the user actually saw, not a newer same-name group.
  const [initialGroups, setInitialGroups] = useState(list?.groups ?? [])
  const [staleGroup, setStaleGroup] = useState<string | null>(null)
  const groupSelect = useRef<HTMLSelectElement>(null)
  const groupInput = useRef<HTMLInputElement>(null)
  const reselected = useRef(false)
  const retry = useRef<HTMLButtonElement>(null)
  const [review, setReview] = useState<{ name: string; message: string; missing: boolean } | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const awaitingGroups = (staleGroup !== null || review !== null) && (refreshing || listFailure !== null)
  const [mode, setMode] = useState<'menu' | 'edit' | 'delete'>(action.kind === 'manage-group' ? 'menu' : 'edit')
  const [style, setStyle] = useState<DockStyle>()
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; existingId?: string } | null>(null)
  const choosingGroup = action.kind === 'register' || action.kind === 'create'
  const existingGroup = choosingGroup && group ? initialGroups.find(item => item.name === group) : undefined
  const id = dockId.trim()
  const candidate = value.trim()
  const preview = action.kind === 'worktree' && candidate
    ? worktreePreview(action.source, action.parent, candidate)
    : null
  const busy = pending !== null

  useEffect(() => {
    const element = dialog.current!
    const trigger = document.activeElement as HTMLElement | null
    const row = trigger?.closest('.dock-item')
    element.showModal()
    return () => {
      element.close()
      // Switching layouts replaces inline management controls with the row's menu.
      const target = trigger?.isConnected ? trigger : row?.querySelector<HTMLButtonElement>('.dock-item__more')
        ?? row?.querySelector<HTMLButtonElement>('.dock-item__open')
      target?.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (action.kind !== 'manage-group') return
    if (mode === 'edit') groupInput.current?.focus()
    if (mode === 'delete') cancel.current?.focus()
  }, [mode, action.kind])

  useEffect(() => {
    if (reselected.current) {
      reselected.current = false
      groupInput.current?.focus()
      return
    }
    if ((!staleGroup && !review) || refreshing) return
    // Don't interrupt edits made while the replacement choices were loading.
    if (document.activeElement === document.body || document.activeElement === dialog.current) {
      (retry.current ?? groupSelect.current ?? cancel.current)?.focus()
    }
  }, [staleGroup, review, refreshing, listFailure])

  async function request(operation: string, response: Promise<DockResult>, target?: DockTarget) {
    setStaleGroup(null)
    setReview(null)
    setPending(operation)
    setError(null)
    const result = await response
    setPending(null)
    if (result.kind === 'ok') return result
    const missingGroup = result.kind === 'rejected' && result.code === 'group-not-found'
    if ((action.kind === 'manage-group' || action.kind === 'new-group') && (missingGroup || result.kind === 'unreachable')) {
      // A lost receipt cannot tell us whether the write committed. Never infer identity from a name.
      setReview({ name: group, message: describeDockFailure(result, operation), missing: missingGroup })
      onStale()
      return
    }
    if (missingGroup) {
      onStale()
      const missing = target && 'groupId' in target ? list?.groups.find(item => item.id === target.groupId)?.name
        : choosingGroup ? group : undefined
      if (missing) {
        setStaleGroup(missing)
        return
      }
    }
    setError({
      message: describeDockFailure(result, operation),
      existingId: result.kind === 'rejected' ? result.existingId : undefined,
    })
  }

  async function locate(existingId: string) {
    const current = list?.docks.some(dock => dock.id === existingId)
      ? list
      : await request('列表读取', fetchDocks())
    if (!current) return
    if (!current.docks.some(dock => dock.id === existingId)) {
      setError({ message: `找不到登记的 Dock：${existingId}` })
      return
    }
    onDone(current, `该目录已登记为 Dock：${existingId}`, existingId)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || staleGroup || action.kind === 'membership' || action.kind === 'remove' || action.kind === 'source' || action.kind === 'new-group' || action.kind === 'manage-group') return
    if (action.kind === 'worktree') {
      if (!preview) return
      const result = await request('创建 Worktree', createWorktree(action.source.id, candidate))
      if (result) onDone(result, `已创建 Worktree：${preview.id}`, preview.id)
      return
    }
    if (!id || !candidate) {
      setError({ message: action.kind === 'register'
        ? '请填写稳定 Dock ID 和服务器上的目录路径。'
        : '请填写稳定 Dock ID 和新 Dock 的名称。' })
      return
    }
    if (group !== group.trim()) {
      setError({ message: '组名不能以空白开头或结尾。' })
      return
    }
    const target = existingGroup ? { groupId: existingGroup.id } : group ? { newGroup: { name: group, style } } : undefined
    // The empty-group buttons disappear when its first member arrives.
    const locateId = action.fromEmpty && action.group?.name === group ? id : undefined
    if (action.kind === 'register') {
      const result = await request('登记', registerDock(id, candidate, target))
      if (result) onDone(result, `已登记：${id} → ${candidate}`, locateId)
    } else {
      const result = await request('新建', createDock(id, candidate, target))
      if (!result) return
      const path = result.docks.find(dock => dock.id === id)?.path
      onDone(result, path === undefined ? '已创建 Dock。' : `已创建：${path}`, locateId)
    }
  }

  async function unregister(target: DockRegistration) {
    const result = await request('取消登记', unregisterDock(target.id))
    if (result) onDone(result, `已取消登记：${target.path}（目录与文件未删除）。`)
  }

  async function removeWorktree(target: DockRegistration) {
    const result = await request('删除 Worktree', deleteWorktree(target))
    if (result) onDone(result, `已删除 Worktree 并取消登记：${target.path}（已保留 Git 分支）。`)
  }

  const existingId = error?.existingId
  const refreshStatus = refreshing ? '正在刷新分组…' : listFailure !== null ? <>
    {listFailure}
    <NierButton ref={retry} onClick={onStale}>重新读取分组</NierButton>
  </> : null
  const feedback = staleGroup ? (
    <div className="dock-feedback" data-testid="dock-feedback" data-kind="error" role="alert">
      目标分组已不存在：「{staleGroup}」。{refreshStatus ?? '请重新选择分组。'}
    </div>
  ) : error && (
    <div className="dock-feedback" data-testid="dock-feedback" data-kind="error" role="alert">
      {error.message}
      {existingId && (
        <NierButton disabled={busy} onClick={() => void locate(existingId)}>
          定位已有 Dock {existingId}
        </NierButton>
      )}
    </div>
  )

  if (action.kind === 'new-group' || action.kind === 'manage-group' || action.kind === 'membership') {
    const editing = action.kind === 'manage-group' ? action.group : undefined
    const moving = action.kind === 'membership'
      ? list?.docks.find(item => item.id === action.target.id) ?? action.target
      : undefined
    const title = moving ? '调整分组' : !editing ? '新建分组' : mode === 'menu' ? editing.name
      : mode === 'edit' ? '编辑分组' : review ? '核对删除结果' : '删除分组？'
    const choices = list?.groups ?? initialGroups
    // Keep the original automatic preview while checking a possibly created group.
    const suggestions = action.kind === 'new-group' && review?.name === group ? initialGroups : choices

    const current = review && !awaitingGroups ? choices.find(item => editing ? item.id === editing.id : item.name === review.name) : undefined
    const gone = !!editing && !!review && (review.missing || (!awaitingGroups && !current))
    const unchanged = current && mode === 'edit' && current.name === group && (!editing || current.style === (style ?? editing.style))
    const reviewedName = (current ?? editing)?.name
    const blocked = busy || awaitingGroups || gone || unchanged || (!!moving && !group)

    async function moveDock(dock: DockRegistration, target: DockTarget) {
      const result = await request('分组', saveDockGroup({ id: dock.id, ...target }), target)
      if (!result) return
      const saved = result.docks.find(item => item.id === dock.id)!
      onDone(result, saved.group ? `已将 ${dock.id} 移至组：${saved.group.name}` : `已将 ${dock.id} 移回未分组。`)
    }

    async function saveGroup(event: FormEvent) {
      event.preventDefault()
      if (blocked || mode === 'menu') return
      if (mode === 'delete' && editing) {
        const result = await request('删除分组', deleteDockGroup(editing.id))
        if (result) onDone(result, '已删除分组：' + reviewedName)
        return
      }
      if (!group || group.trim() !== group) {
        setStaleGroup(null)
        setError({ message: '组名不能为空，且不能以空白开头或结尾。' })
        return
      }
      if (moving) return moveDock(moving, { newGroup: { name: group, style } })
      const result = await request('保存分组', writeDockGroup(editing
        ? { id: editing.id, name: group, style: style ?? editing.style }
        : { name: group, style }))
      if (result) onDone(result, (editing ? '已更新分组：' : '已新建分组：') + group)
    }
    return <dialog ref={dialog} className="dock-modal--native nier-sheet" aria-label={title}
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <form className="dock-dialog nier-dialog" onSubmit={saveGroup}>
        <h2 className="dock-dialog__title">{title}</h2>
        {moving && list && <>
          <div className="dock-source-heading"><DockIcon summary={summaries.get(moving.path)} /><code>{moving.id}</code></div>
          <label className="dock-form__label" htmlFor="dock-membership">选择分组</label>
          <div className="dock-membership">
            <GroupMark style={moving.group?.style} />
            <select ref={groupSelect} id="dock-membership" className="dock-form__input dock-form__select" disabled={busy || awaitingGroups}
              value={moving.groupId ?? ''} onChange={event => void moveDock(moving, { groupId: event.target.value || null })}>
              <GroupChoices list={list} />
            </select>
          </div>
        </>}
        {mode === 'menu' && editing ? <div className="dock-group__menu">
          <NierButton onClick={() => setMode('edit')}>编辑分组</NierButton>
          <NierButton onClick={() => onAction({ kind: 'register', group: editing })}>登记已有目录</NierButton>
          <NierButton disabled={!list?.creation.available} onClick={() => onAction({ kind: 'create', group: editing, parent: list?.creation.parentDirectory })}>新建 Dock</NierButton>
          {!list?.creation.available && <p>{list?.creation.reason ?? '请先配置 Dock 创建父目录。'}</p>}
          <NierButton variant="danger" onClick={() => setMode('delete')}>删除分组</NierButton>
        </div> : mode === 'delete' ? !gone && !awaitingGroups && <p>删除「{reviewedName}」后，{list?.docks.filter(dock => dock.groupId === editing?.id).length} 个 Dock 将移至未分组末尾。不会取消登记或删除目录、Worktree 和分支。</p> : <>
          <label className="dock-form__label" htmlFor="dock-group-name">{moving ? '新组名' : '分组名称'}</label>
          <input ref={groupInput} id="dock-group-name" className="dock-form__input" value={group} disabled={busy} readOnly={gone} autoComplete="off"
            placeholder={moving ? '输入新组名，创建并移入' : undefined}
            onChange={event => { setGroup(event.target.value); setError(null) }} />
          {(!moving || group) && <GroupPatterns name={group} groups={suggestions} style={style ?? editing?.style}
            onChange={setStyle} disabled={busy || gone} />}
        </>}
        {review && <div className="dock-feedback" data-testid="dock-feedback" data-kind="error" role="alert">
          {review.missing ? awaitingGroups && '目标分组已不存在。' : review.message}
          {refreshStatus ?? <span>{gone ? <>原分组已不在列表中。{mode === 'delete' ? '请关闭窗口，核对成员归属。' : '可复制草稿，关闭后重新选择分组。'}</>
            : current ? <>{editing ? '当前分组' : '已有同名分组'}：「{current.name}」，纹样 {dockStyles.indexOf(current.style) + 1}。</>
              : <>当前列表中没有「{review.name}」。</>}</span>}
        </div>}
        {feedback}
        <div className="dock-dialog__actions">
          <NierButton ref={cancel} disabled={busy} onClick={onClose}>{gone ? '关闭' : '取消'}</NierButton>
          {mode !== 'menu' && !gone && <NierButton type="submit" disabled={blocked} variant={mode === 'delete' ? 'danger-confirm' : 'primary'}>
            {moving ? '创建并移入' : mode === 'delete' ? '确认删除分组' : '保存分组'}
          </NierButton>}
        </div>
      </form>
    </dialog>
  }

  if (action.kind === 'source') {
    const { target, candidates } = action
    const byId = new Map(candidates.map(source => [source.id, source]))
    const ordered = []
    for (const dock of list?.docks ?? []) {
      const source = byId.get(dock.id)
      if (source) {
        ordered.push({ ...source, group: dock.group, summary: summaries.get(dock.path) })
        byId.delete(dock.id)
      }
    }
    for (const source of byId.values()) ordered.push({ ...source, group: undefined, summary: undefined })
    const sections = dockSections(ordered, source => source.group)
    const changed = dockId !== '' && dockId !== target.sourceDockId
    async function save(sourceId: string | null) {
      const result = await request('设置来源', saveWorktreeSource(target.id, sourceId))
      if (result) onDone(result, sourceId ? `已设置来源 Dock：${sourceId}` : `已清除 ${target.id} 的来源。`)
    }
    return (
      <dialog className="dock-modal--native nier-sheet" ref={dialog} aria-labelledby="dock-source-title" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
        <form className="dock-dialog nier-dialog" onSubmit={event => { event.preventDefault(); if (changed && !busy) void save(dockId) }}>
          <h2 id="dock-source-title" className="dock-dialog__title">选择来源 Dock</h2>
          <p className="dock-dialog__hint"><code>{target.id}</code> 将与来源 Dock 当前检出的分支比较。</p>
          {target.sourceDockId && !candidates.some(source => source.id === target.sourceDockId) && (
            <p>来源不可用：<code>{target.sourceDockId}</code></p>
          )}
          {candidates.length === 0 && <p>同一仓库中没有可选的来源 Dock。</p>}
          {sections.map(({ group, items }) => (
            <div key={group?.id ?? ''}>
              {sections.some(section => section.group) && <strong className="dock-source-heading"><GroupMark style={group?.style} />{group ? `组：${group.name}` : '未分组'}</strong>}
              {items.map(source => (
                <label className="dock-source-option" key={source.id}>
                  <input type="radio" name="source" value={source.id} checked={dockId === source.id} disabled={busy}
                    onChange={() => { setDockId(source.id); setError(null) }} />
                  <DockIcon summary={source.summary} /><span>{source.id} · {source.branch ?? '无目标分支'}</span>
                </label>
              ))}
            </div>
          ))}
          {feedback}
          <div className="dock-dialog__actions">
            <NierButton disabled={busy} onClick={onClose}>取消</NierButton>
            {target.sourceDockId && <NierButton disabled={busy} onClick={() => void save(null)}>清除来源</NierButton>}
            <NierButton type="submit" variant="primary" disabled={busy || !changed}>{busy ? '正在保存…' : '保存'}</NierButton>
          </div>
        </form>
      </dialog>
    )
  }

  if (action.kind === 'remove') {
    const { target, linked } = action
    return (
      <dialog className="dock-modal--native nier-sheet" ref={dialog} aria-labelledby="dock-remove-title" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
        <div className="dock-dialog nier-dialog">
          <h2 id="dock-remove-title" className="dock-dialog__title">{linked ? '删除 Worktree？' : '取消登记？'}</h2>
          <p className="dock-dialog__hint">{linked
            ? `将取消 ${target.id} 的登记，并删除整个工作树目录，包括 Git 忽略的文件。此操作无法撤销，Git 分支会保留。`
            : `仅移除 ${target.id} 的登记，不删除目录或文件。依赖此 ID 的操作需要重新登记后才能使用。`}</p>
          <code className="dock-item__path">{target.path}</code>
          {linked && <p>如需保留目录和所有文件，请选择「仅取消登记」。</p>}
          {feedback}
          <div className="dock-dialog__actions">
            <NierButton disabled={busy} onClick={onClose}>保留登记</NierButton>
            {linked && (
              <NierButton disabled={busy} onClick={() => void unregister(target)}>
                {pending === '取消登记' ? '正在取消…' : '仅取消登记'}
              </NierButton>
            )}
            <NierButton variant="danger-confirm" disabled={busy} onClick={() => void (linked ? removeWorktree(target) : unregister(target))}>
              {linked ? (pending === '删除 Worktree' ? '正在删除…' : '确认删除 Worktree') : (busy ? '正在取消…' : '确认取消登记')}
            </NierButton>
          </div>
        </div>
      </dialog>
    )
  }

  const registering = action.kind === 'register'
  const worktree = action.kind === 'worktree'
  const title = registering ? '登记 Dock' : worktree ? '创建 Worktree' : '新增 Dock'
  const field = registering ? 'dock-path' : worktree ? 'worktree-branch' : 'dock-name'
  return (
    <dialog className="dock-modal--native nier-sheet" ref={dialog} closedby="none" aria-label={title} onCancel={event => event.preventDefault()}>
      <form className="dock-dialog nier-dialog" data-testid={`${action.kind}-dialog`} aria-label={title} onSubmit={event => void submit(event)}>
        <h2 className="dock-dialog__title">{registering ? '登记已有目录' : title}</h2>
        <p className="dock-dialog__hint">
          {registering ? '输入当前 server 上的绝对目录路径，并填写 Map 使用的稳定 ID。每台 server 独立登记；取消登记不会删除目录或文件。'
            : worktree ? <>从 <code>{action.source.id}</code> 的当前 HEAD 创建新分支，工作树将登记在来源 Dock 下方。</>
              : <>将在 <code>{action.parent ?? '配置的父目录'}</code> 下创建直接子目录，执行 git init 后加入登记列表。</>}
        </p>
        {!worktree && (
          <>
            <label className="dock-form__label" htmlFor="dock-id">Dock ID</label>
            <input id="dock-id" data-testid="dock-id" className="dock-form__input" value={dockId} onChange={event => { setDockId(event.target.value); setError(null) }} disabled={busy} placeholder="namespace/name" aria-describedby="dock-id-help" />
            <p id="dock-id-help">{registering
              ? '填写唯一稳定 ID，建议 namespace/name；Map 与 Agent/Run 引用 ID，不引用本机路径。'
              : '填写唯一稳定 ID，建议 namespace/name；此 ID 创建后不可修改。'}</p>
          </>
        )}
        <label className="dock-form__label" htmlFor={field}>
          {registering ? '服务器目录路径' : worktree ? '新分支名称' : '新 Dock 名称'}
        </label>
        <input
          id={field}
          data-testid={action.kind === 'create' ? 'create-name' : field}
          className="dock-form__input"
          value={value}
          onChange={event => { setValue(event.target.value); setError(null) }}
          placeholder={registering ? 'C:\\Projects\\example' : worktree ? 'feature/login' : 'new-project'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={busy}
        />
        {!worktree && <>
          <label className="dock-form__label" htmlFor="dock-group">分组（可选）</label>
          {staleGroup && list ? <select ref={groupSelect} id="dock-group" className="dock-form__input dock-form__select" value="stale"
            disabled={awaitingGroups}
            onChange={event => {
              const groupId = event.target.value
              reselected.current = true
              setInitialGroups(list.groups)
              setGroup(groupId ? list.groups.find(item => item.id === groupId)!.name : '')
              setStaleGroup(null)
              setError(null)
            }}>
            <option value="stale" disabled>原分组「{group}」已删除，请重新选择</option>
            <GroupChoices list={list} />
          </select> : <input ref={groupInput} id="dock-group" className="dock-form__input" list="dock-group-names" disabled={busy}
            autoComplete="off" placeholder="选择或输入组名，留空则未分组" value={group}
            onChange={event => { setGroup(event.target.value); setError(null) }} />}
          <datalist id="dock-group-names">
            {initialGroups.map(group => <option key={group.id} value={group.name} />)}
          </datalist>
          {group && !existingGroup && !staleGroup && <GroupPatterns creating name={group} groups={initialGroups}
            style={style} onChange={setStyle} disabled={busy} />}
        </>}
        {worktree && (
          <div className="dock-preview">
            <label htmlFor="worktree-id">Dock ID</label>
            <output id="worktree-id">{preview?.id ?? '输入分支名称后自动生成'}</output>
            <label htmlFor="worktree-path">目录路径</label>
            <output id="worktree-path">{preview?.path ?? action.parent}</output>
          </div>
        )}
        {feedback}
        <div className="dock-dialog__actions">
          <NierButton data-testid={`${action.kind}-cancel`} disabled={busy} onClick={onClose}>取消</NierButton>
          <NierButton type="submit" variant="primary" data-testid={`${action.kind}-dock`} disabled={busy || staleGroup !== null || (worktree && !preview)}>
            {registering ? '登记' : worktree ? (busy ? '正在创建…' : '创建 Worktree') : '创建'}
          </NierButton>
        </div>
      </form>
    </dialog>
  )
}
