import { useEffect, useRef, useState } from 'react'

import { AgentLaunchDialog } from '../agents/AgentLaunchDialog'
import type { ConsoleAgent } from '../controllers/agentController'
import { GroupButton, announceGroupChange } from '../app/entityGroups'
import { dockOrder, dockSections, type DockMove } from './dockGroups'
import { readRecent, writeRecent } from './recent'
import { InspectorHeading } from '../app/InspectorHeading'
import { MobileHeader } from '../app/MobileHeader'
import { useIsMobile } from '../app/viewport'
import { NierButton } from '../app/NierButton'
import { NierTitleText } from '../app/NierTitleText'
import { GitAheadIndicator } from './git/GitAheadIndicator'
import { DockBrowser } from './browser/DockBrowser'
import { DockDialog, type DockAction } from './DockDialog'
import { DockOrderHandle } from './DockOrderHandle'
import type { DockSummary, WorktreeMerge } from '../controllers/dockGitController'
import { useDockCatalog } from './useDockCatalog'
import { useDockWatch } from './useDockWatch'
import {
  describeDockFailure,
  saveDockGroup,
  saveDockOrder,
  type DockList,
  type DockRegistration,
} from '../controllers/dockController'
import { dockDisplayName } from './dockDisplay'
import './docks.css'
import { replaceReaderLocation, selectedReaderLocation } from './reader/readerLocation'
import {
  describeWatchProblem,
  type DockWatchFeed,
} from './dockWatch'

const collapseKey = 'dock-group-collapse'

function initialCollapsed() {
  const saved = readRecent(collapseKey, 'groups')
  return new Set<string>(Array.isArray(saved) ? saved.filter(value => typeof value === 'string') : [])
}

type Feedback = {
  kind: 'success' | 'error'
  text: string
}

type Location = { id: string; focus: 'open' | 'handle' | 'source' }

function worktreeLabels(sourceId: string | undefined, merge: WorktreeMerge) {
  if (merge.kind === 'unset') return { source: '设置来源 Dock' }
  if (!sourceId || merge.kind === 'unavailable') return { source: '来源不可用' }
  const name = `来源：${dockDisplayName(sourceId)}`
  if (!('branch' in merge)) return { source: name, status: '无目标分支' }
  const source = `${name} · ${merge.branch}`
  switch (merge.kind) {
    case 'synced': return { source, status: '已同步' }
    case 'merged': return { source, status: '已合入' }
    case 'unmerged': return { source, status: `未合入 ${merge.count}` }
  }
}

/** 每次进入 Dock 入口都读取服务端的有序登记列表。 */
export function DocksPanel({
  active,
  watchFeed,
  onConsoleLaunched,
}: {
  onConsoleLaunched?: (agent: ConsoleAgent) => void
  active: boolean
  watchFeed?: DockWatchFeed
}) {
  const mobile = useIsMobile()
  const watch = useDockWatch(watchFeed, active)

  const [ordering, setOrdering] = useState(false)
  const [dialog, setDialog] = useState<DockAction | null>(null)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const [agentDock, setAgentDock] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [location, setLocation] = useState<Location | null>(null)
  const locatedRow = useRef<HTMLLIElement>(null)
  const feedbackRef = useRef<HTMLParagraphElement>(null)

  // 当前进入的 Dock；顶层 tab 往返期间保持，返回列表时才清除。
  const [openRegistration, setOpenDock] = useState<DockRegistration | null>(null)
  const openDock = openRegistration?.path ?? null
  const [initialReader, setInitialReader] = useState(selectedReaderLocation)
  const { list, setList, summaries, progress, refresh } = useDockCatalog(
    active && openDock === null, ordering || dialog !== null, watch.docks,
  )
  const docks = list?.docks ?? null
  const creation = list?.creation
  const listFailure = progress.kind === 'failed' && progress.source === 'list' ? progress.message : null
  const loading = progress.kind === 'registry' || progress.kind === 'loading'
  const busy = loading || ordering
  const canOrder = progress.kind === 'ready' && !ordering
  const locationReady = location && (location.focus !== 'source' || !busy) &&
    docks?.some(dock => dock.id === location.id && summaries.has(dock.path))
  const [restorePending, setRestorePending] = useState(initialReader !== null)
  const listScroll = useRef(0)
  useEffect(() => {
    window.scrollTo({ top: openDock === null ? listScroll.current : 0 })
  }, [openDock])

  useEffect(() => {
    const row = locatedRow.current
    if (!active || !location || !locationReady || !row) return
    row.querySelector<HTMLButtonElement>(`.dock-item__${location.focus}`)?.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: location.focus === 'open' ? 'center' : 'nearest' })
    const timeout = window.setTimeout(() => setLocation(null), 1800)
    return () => window.clearTimeout(timeout)
  }, [active, location, locationReady])

  useEffect(() => {
    if (active && feedback?.kind === 'error') feedbackRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active, feedback])

  useEffect(() => {
    if (!restorePending || initialReader === null || docks === null) return
    const registration = docks.find(dock => dock.id === initialReader.dockId)
    if (registration === undefined) return
    setOpenDock(registration)
    setRestorePending(false)
  }, [restorePending, initialReader, docks])

  function openDialog(action: DockAction) {
    setDialog(action)
    setFeedback(null)
    setLocation(null)
  }

  function finishDialog(current: DockList, message: string, locateId?: string) {
    setDialog(null)
    setFeedback({ kind: 'success', text: message })
    if (locateId) {
      setQuery('')
      const group = current.docks.find(dock => dock.id === locateId)?.group ?? ''
      if (collapsed.has(group)) toggleGroup(group)
      setLocation({ id: locateId, focus: 'open' })
    } else if (dialog?.kind === 'source') {
      setLocation({ id: dialog.target.id, focus: 'source' })
    }
    if (current !== list) void refresh(current)
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  function toggleGroup(name: string) {
    const next = new Set(collapsed)
    if (!next.delete(name)) next.add(name)
    setCollapsed(next)
    writeRecent(collapseKey, 'groups', [...next], 1)
  }

  async function changeGroup(id: string, group: string | null) {
    const result = await saveDockGroup({ id, group })
    if (result.kind !== 'ok') throw new Error(describeDockFailure(result, '分组'))
    setFeedback({ kind: 'success', text: group ? `已将 ${id} 移至组：${group}` : `已将 ${id} 移回未分组。` })
    void refresh(result)
  }

  async function move(move: DockMove) {
    if (!canOrder || !docks || normalizedQuery) return
    const order = dockOrder(docks, move)
    if (!order) return
    setOrdering(true)
    setLocation(null)
    setFeedback(null)
    const result = await saveDockOrder(order.ids, order.change)
    setOrdering(false)
    if (result.kind !== 'ok') {
      setFeedback({ kind: 'error', text: describeDockFailure(result, '排序') })
      return
    }
    setList(result)
    announceGroupChange()
    if (move.kind === 'group') {
      setFeedback({ kind: 'success', text: `已调整分组顺序：${move.name}` })
    } else {
      const { id } = move
      if (!order.change || !collapsed.has(order.change.group ?? '')) setLocation({ id, focus: 'handle' })
      setFeedback({ kind: 'success', text: `已调整顺序：${id} 移至第 ${order.ids.indexOf(id) + 1} 位。` })
    }
  }

  function badgeFor(summary: DockSummary) {
    if (summary.error !== undefined) {
      return (
        <span
          className="dock-badge dock-badge--error"
          data-testid="dock-badge"
          role="img"
          aria-label={`待提交状态不可用：${summary.error}`}
          title={summary.error}
        >
          状态不可用
        </span>
      )
    }
    if (!summary.repository) return null
    return (
      <>
        {!summary.linkedWorktree && <GitAheadIndicator sync={summary.sync} />}
        {summary.pendingCount !== undefined && summary.pendingCount > 0 && (
          <span
            className="dock-badge"
            data-testid="dock-badge"
            data-conflict={summary.conflict ? 'true' : undefined}
            aria-label={`${summary.pendingCount} 项待提交${summary.conflict ? '，存在冲突' : ''}`}
            title={`${summary.pendingCount} 项待提交${summary.conflict ? '，存在冲突' : ''}`}
          >
            {summary.pendingCount}
          </span>
        )}
      </>
    )
  }

  // 列表上的监听问题只针对当前登记项：取消登记后残留的旧健康状态不应继续困扰页面。
  const registeredPaths = new Set<string>()
  const groupNames: string[] = []
  for (const dock of docks ?? []) {
    registeredPaths.add(dock.path)
    if (dock.group && dock.group !== groupNames.at(-1)) groupNames.push(dock.group)
  }
  const failedWatch =
    watch.docks.find(
      (entry) => entry.health === 'error' && registeredPaths.has(entry.dock),
    ) ?? null
  const listProblem =
    docks === null || docks.length === 0
      ? null
      : describeWatchProblem(watch.connection, failedWatch, failedWatch?.dock)

  if (restorePending && initialReader !== null) {
    const error = listFailure ?? (docks !== null
      ? `Dock ${initialReader.dockId} 已取消登记，无法恢复 HTML 阅读。`
      : null)
    const back = () => {
      replaceReaderLocation(null)
      setInitialReader(null)
      setRestorePending(false)
    }
    return (
      <section className="inspector" data-testid="reader-recovery">
        {mobile ? <>
          <MobileHeader title="恢复 HTML 阅读" back={{ label: '返回 Dock', onClick: back }} />
          <code className="dock-reader-path">{initialReader.path}</code>
        </> : <InspectorHeading title="恢复 HTML 阅读" meta={<code>{initialReader.path}</code>} />}
        {loading || error === null
          ? <p className="inspector-note" role="status">正在读取 Dock……</p>
          : <p className="inspector-note" role="alert">{error}</p>}
        <div className="inspector-actions">
          <NierButton disabled={loading} onClick={() => void refresh()}>重试</NierButton>
          {!mobile && <NierButton onClick={back}>返回 Dock</NierButton>}
        </div>
      </section>
    )
  }

  const launchDialog = agentDock !== null && (
    <AgentLaunchDialog dock={agentDock} onConsoleLaunched={onConsoleLaunched} onClose={() => setAgentDock(null)} />
  )
  if (openRegistration !== null) {
    const watchEntry =
      watch.docks.find((entry) => entry.dock === openDock) ?? null
    return (
      <section className="docks" data-testid="file-list">
        <DockBrowser
          key={openRegistration.id}
          dock={openRegistration.path}
          dockId={openRegistration.id}
          initialReader={initialReader?.dockId === openRegistration.id ? initialReader : undefined}
          active={active}
          watch={{
            entry: watchEntry,
            connection: watch.connection,
            generation: watchEntry?.generation ?? 0,
          }}
          onLaunch={() => setAgentDock(openRegistration.id)}
          onBack={() => {
            setOpenDock(null)
            setInitialReader(null)
          }}
        />
        {launchDialog}
      </section>
    )
  }

  const visibleDocks = []
  for (const registration of docks ?? []) {
    const summary = summaries.get(registration.path)
    if (!summary) continue
    if (normalizedQuery && !`${registration.id} ${registration.path}`.toLocaleLowerCase().includes(normalizedQuery)) continue
    visibleDocks.push({ registration, summary })
  }
  const parent = creation?.available ? creation.parentDirectory : undefined
  const grouped = groupNames.length > 0
  const sections = grouped ? dockSections(visibleDocks, item => item.registration.group) : []

  function renderDock({ registration, summary }: { registration: DockRegistration; summary: DockSummary }) {
    const { id, path } = registration
    const linked = summary.linkedWorktree === true
    const sourceDockId = linked ? summary.sourceDockId : undefined
    const labels = linked ? worktreeLabels(sourceDockId, summary.merge) : null
    const removeLabel = linked ? '删除 Worktree' : '取消登记'
    const highlighted = location?.id === id
    return (
      <li
        key={id}
        ref={highlighted ? locatedRow : undefined}
        className="dock-item"
        data-testid="dock-item"
        data-dock-path={path}
        data-dock-id={id}
        data-linked-worktree={linked || undefined}
        data-highlighted={highlighted || undefined}
      >
        {!normalizedQuery && (
          <DockOrderHandle kind="dock" id={id} disabled={!active || !canOrder || (docks?.length ?? 0) < 2} onMove={move} />
        )}
        <div className="dock-item__body">
          <button
            type="button"
            className="dock-item__open"
            aria-label={`浏览 ${path}`}
            aria-description={linked ? `Worktree · ${summary.branch ?? 'HEAD（已分离）'}` : undefined}
            title={path}
            data-testid="open-dock"
            disabled={ordering}
            onClick={() => { listScroll.current = window.scrollY; setOpenDock(registration) }}
          >
            <span className="dock-item__identity">
              {linked && (
                <strong className="dock-item__branch">
                  <span className="dock-item__tag">WT</span>
                  {summary.branch ?? 'HEAD（已分离）'}
                </strong>
              )}
              <span className="dock-item__name">{dockDisplayName(id)}</span>
              <code>{id}</code>
              <span className="dock-item__path">{path}</span>
            </span>
            <span className="dock-item__status">{badgeFor(summary)}</span>
          </button>
          {linked && labels && (
            <div className="dock-item__comparison">
              <button
                type="button"
                className="dock-item__source"
                title={sourceDockId}
                aria-haspopup="dialog"
                disabled={busy}
                onClick={() => openDialog({ kind: 'source', target: { id, path, sourceDockId }, candidates: summary.sourceCandidates })}
              >
                {labels.source}
              </button>
              {labels.status && <span className="dock-item__merge" data-kind={summary.merge.kind}>{labels.status}</span>}
            </div>
          )}
        </div>
        <div className="dock-item__actions">
          <GroupButton name={id} group={registration.group} names={groupNames} disabled={busy}
            onSave={group => changeGroup(id, group)} />
          <NierButton
            data-testid="dock-launch-agent"
            aria-label={`从 ${path} 发起 Agent`}
            title={`从 ${path} 发起 Agent`}
            disabled={ordering}
            onClick={() => setAgentDock(id)}
          >
            发起 Agent
          </NierButton>
          {summary.repository && (
            <NierButton
              aria-label={`创建 Worktree ${path}`}
              title={parent ? `从 ${id} 的当前 HEAD 创建 Worktree` : '请先配置 core.roots.dock_parent'}
              disabled={busy || !parent}
              onClick={() => parent && openDialog({ kind: 'worktree', source: registration, parent })}
            >
              创建 Worktree
            </NierButton>
          )}
          <NierButton
            variant="danger"
            aria-label={`${removeLabel} ${path}`}
            title={`${removeLabel} ${path}`}
            disabled={busy}
            onClick={() => openDialog({ kind: 'remove', target: registration, linked })}
          >
            {removeLabel}
          </NierButton>
        </div>
      </li>
    )
  }

  const actions = <>
    <NierButton data-testid="register-open" disabled={busy} onClick={() => openDialog({ kind: 'register' })}>
      登记已有目录
    </NierButton>
    <NierButton variant="primary" data-testid="create-open" disabled={busy || !creation?.available}
      onClick={() => openDialog({ kind: 'create', parent })}>
      新建 Dock
    </NierButton>
  </>
  return (
    <section className="docks docks--register nier-form" data-testid="file-list" aria-label={mobile ? 'Dock' : undefined} aria-labelledby={mobile ? undefined : 'dock-title'}>
      {mobile ? <MobileHeader title="Dock" more={actions} /> : (
        <header className="nier-toolbar">
          <div>
            <h1 id="dock-title"><NierTitleText>Dock</NierTitleText></h1>
            <p className="docks__intro">服务器上的工作目录，连接文件、Git 与 Agent。</p>
          </div>
          <div className="nier-toolbar-actions">{actions}</div>
        </header>
      )}

      {creation && !creation.available && (
        <p className="dock-note" data-testid="create-unavailable" role="note">
          暂时无法新建 Dock 或创建 Worktree。{creation.reason ?? '请在 Config 中检查 docks.create_parent_directory。'}
        </p>
      )}

      {listProblem !== null && (
        <p
          className="watch-warning"
          data-testid={listProblem.kind === 'listener' ? 'watch-error' : 'watch-stale'}
          role="alert"
        >
          {listProblem.text}
        </p>
      )}

      {feedback !== null && (
        <p
          ref={feedbackRef}
          className="dock-feedback"
          data-testid="dock-feedback"
          data-kind={feedback.kind}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.text}
        </p>
      )}

      <div className="nier-sheet docks__catalog">
        <div className="docks__toolbar">
          <h2 className="docks__heading">
            已登记的目录
            <span className="docks__count" aria-live="polite">
              {docks === null ? '—' : progress.kind === 'loading'
                ? `已加载 ${progress.loaded} / ${docks.length}`
                : `${visibleDocks.length} / ${docks.length}`}
            </span>
          </h2>
          <label className="docks__search">
            <span>查找 Dock</span>
            <input className="dock-form__input" type="search" value={query} disabled={ordering} onChange={event => setQuery(event.target.value)} placeholder="名称、ID 或路径" />
          </label>
        </div>

        {listFailure !== null && (
          <p className="dock-error" data-testid="dock-list-error" role="alert">
            {listFailure}
          </p>
        )}

        {progress.kind === 'failed' && progress.source === 'overview' && (
          <p className="dock-error" data-testid="dock-overview-error" role="alert">
            {progress.message}
          </p>
        )}

        {docks !== null &&
          (docks.length === 0 ? (
            <p className="docks__message" data-testid="dock-empty">
              尚未登记 Dock。登记服务器上的已有目录，或新建一个工作目录。
            </p>
          ) : (visibleDocks.length > 0 || (normalizedQuery && progress.kind === 'ready')) && (
            <ul className="dock-list" data-testid="dock-list" aria-busy={busy}>
              {visibleDocks.length === 0 && <li className="docks__message">没有匹配的目录。<NierButton onClick={() => setQuery('')}>清除搜索</NierButton></li>}
              {grouped ? sections.map(({ group, items }) => {
                const key = group ?? ''
                const expanded = Boolean(normalizedQuery) || !collapsed.has(key)
                return (
                  <li className="dock-group" key={key} data-group-name={group}>
                    <div className="dock-group__heading" data-group-end={items.at(-1)!.registration.id}>
                      {group && !normalizedQuery && (
                        <DockOrderHandle kind="group" id={group} disabled={!active || !canOrder || groupNames.length < 2} onMove={move} />
                      )}
                      <button type="button" className="dock-group__toggle" aria-expanded={expanded}
                        disabled={ordering || Boolean(normalizedQuery)} onClick={() => toggleGroup(key)}>
                        {group ? `组：${group}` : '未分组'}
                        <span className="docks__count">{items.length}</span>
                      </button>
                    </div>
                    {expanded && <ul className="dock-group__members">{items.map(renderDock)}</ul>}
                  </li>
                )
              }) : visibleDocks.map(renderDock)}
            </ul>
          ))}
        {loading && (
          <div className="docks__skeleton" data-testid="dock-loading" role="status" aria-label="正在加载 Dock">
            <span />
          </div>
        )}
      </div>

      {dialog && <DockDialog action={dialog} list={list} onClose={() => setDialog(null)} onDone={finishDialog} />}
      {launchDialog}
    </section>
  )
}
