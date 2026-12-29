import { useEffect, useRef, useState, type FormEvent } from 'react'
import { NierButton } from '../app/NierButton'
import {
  createDock,
  createWorktree,
  deleteWorktree,
  describeDockFailure,
  fetchDocks,
  registerDock,
  saveWorktreeSource,
  unregisterDock,
  type DockList,
  type DockRegistration,
  type DockResult,
} from '../controllers/dockController'
import type { SourceCandidate } from '../controllers/dockGitController'
import { dockDisplayName } from './dockDisplay'
import { dockSections } from './dockGroups'

export type DockAction =
  | { kind: 'register' }
  | { kind: 'create'; parent?: string }
  | { kind: 'worktree'; source: DockRegistration; parent: string }
  | { kind: 'source'; target: DockRegistration; candidates: SourceCandidate[] }
  | { kind: 'remove'; target: DockRegistration; linked: boolean }

type Props = {
  action: DockAction
  list: DockList | null
  onClose: () => void
  onDone: (list: DockList, message: string, locateId?: string) => void
}

function worktreePreview(source: DockRegistration, parent: string, branch: string) {
  const id = `${source.id.replace(/[\\/]+$/, '')}-${branch.replaceAll('/', '-')}`
  const separator = parent.includes('\\') ? '\\' : '/'
  return { id, path: `${parent.replace(/[\\/]+$/, '')}${separator}${dockDisplayName(id)}` }
}

export function DockDialog({ action, list, onClose, onDone }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [dockId, setDockId] = useState(action.kind === 'source' ? action.target.sourceDockId ?? '' : '')
  const [value, setValue] = useState('')
  const [group, setGroup] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; existingId?: string } | null>(null)
  const id = dockId.trim()
  const candidate = value.trim()
  const preview = action.kind === 'worktree' && candidate
    ? worktreePreview(action.source, action.parent, candidate)
    : null
  const busy = pending !== null

  useEffect(() => {
    const element = dialog.current!
    const trigger = document.activeElement as HTMLElement | null
    element.showModal()
    return () => {
      element.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  async function request(operation: string, response: Promise<DockResult>) {
    setPending(operation)
    setError(null)
    const result = await response
    setPending(null)
    if (result.kind === 'ok') return result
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
    if (busy || action.kind === 'remove' || action.kind === 'source') return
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
    if (action.kind === 'register') {
      const result = await request('登记', registerDock(id, candidate, group || undefined))
      if (result) onDone(result, `已登记：${id} → ${candidate}`)
    } else {
      const result = await request('新建', createDock(id, candidate, group || undefined))
      if (!result) return
      const path = result.docks.find(dock => dock.id === id)?.path
      onDone(result, path === undefined ? '已创建 Dock。' : `已创建：${path}`)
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
  const feedback = error && (
    <div className="dock-feedback" data-testid="dock-feedback" data-kind="error" role="alert">
      {error.message}
      {existingId && (
        <NierButton disabled={busy} onClick={() => void locate(existingId)}>
          定位已有 Dock {existingId}
        </NierButton>
      )}
    </div>
  )

  if (action.kind === 'source') {
    const { target, candidates } = action
    const byId = new Map(candidates.map(source => [source.id, source]))
    const ordered = []
    for (const dock of list?.docks ?? []) {
      const source = byId.get(dock.id)
      if (source) {
        ordered.push({ ...source, group: dock.group })
        byId.delete(dock.id)
      }
    }
    for (const source of byId.values()) ordered.push({ ...source, group: undefined })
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
            <div key={group ?? ''}>
              {sections[0].group && <strong>{group ? `组：${group}` : '未分组'}</strong>}
              {items.map(source => (
                <label className="dock-source-option" key={source.id}>
                  <input type="radio" name="source" value={source.id} checked={dockId === source.id} disabled={busy}
                    onChange={() => { setDockId(source.id); setError(null) }} />
                  <span>{source.id} · {source.branch ?? '无目标分支'}</span>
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
          <input id="dock-group" className="dock-form__input" list="dock-group-names" disabled={busy}
            autoComplete="off" placeholder="选择或输入组名，留空则未分组" value={group}
            onChange={event => { setGroup(event.target.value); setError(null) }} />
          <datalist id="dock-group-names">
            {dockSections(list?.docks ?? [], dock => dock.group).map(({ group }) =>
              group && <option key={group} value={group} />)}
          </datalist>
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
          <NierButton type="submit" variant="primary" data-testid={`${action.kind}-dock`} disabled={busy || (worktree && !preview)}>
            {registering ? '登记' : worktree ? (busy ? '正在创建…' : '创建 Worktree') : '创建'}
          </NierButton>
        </div>
      </form>
    </dialog>
  )
}
