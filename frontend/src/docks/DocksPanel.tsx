import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Ellipsis, Search } from 'lucide-react'

import { AgentLaunchDialog } from '../agents/AgentLaunchDialog'
import type { ConsoleAgent } from '../controllers/agentController'
import { GroupTrigger, announceGroupChange } from '../app/entityGroups'
import { dockOrder, orderedSections, type DockMove } from './dockGroups'
import { readRecent, writeRecent } from './recent'
import { InspectorHeading } from '../app/InspectorHeading'
import { MobileHeader } from '../app/MobileHeader'
import { MobileSheet } from '../app/MobileSheet'
import { useMobileBack } from '../app/useMobileBack'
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
  saveGroupOrder,
  type DockList,
  type DockRegistration,
} from '../controllers/dockController'
import { DockIcon, GroupMark } from './DockArt'
import { dockDisplayName } from './dockDisplay'
import './docks.css'
import './dock-handheld.css'
import { replaceReaderLocation, selectedReaderLocation } from './reader/readerLocation'
import {
  describeWatchProblem,
  type DockWatchFeed,
} from './dockWatch'

const collapseKey = 'dock-group-collapse-v2'

function initialCollapsed() {
  const saved = readRecent(collapseKey, 'groups')
  return new Set<string>(Array.isArray(saved) ? saved.filter(value => typeof value === 'string') : [])
}

type OrderOrigin = { kind: 'group' | 'dock'; id: string }
type Feedback =
  | { kind: 'success'; text: string }
  | { kind: 'error'; text: string; origin: OrderOrigin }

type Location = { id: string; focus: 'open' | 'source' | 'membership' }

// A live Git update can remove a focused action. Return to the same row, not a different action.
function keepRowFocus(control: HTMLElement | null) {
  if (!control) return
  return () => {
    if (control !== document.activeElement) return
    const open = control.closest('.dock-item')?.querySelector<HTMLButtonElement>('.dock-item__open')
    queueMicrotask(() => {
      if (open?.isConnected && document.activeElement === document.body) open.focus({ preventScroll: true })
    })
  }
}

function worktreeLabels(sourceId: string | undefined, merge: WorktreeMerge, fullId = false) {
  if (merge.kind === 'unset') return { source: '设置来源 Dock' }
  if (!sourceId || merge.kind === 'unavailable') return { source: '来源不可用' }
  const name = `来源：${fullId ? sourceId : dockDisplayName(sourceId)}`
  if (!('branch' in merge)) return { source: name, status: '无目标分支' }
  const source = `${name} · ${merge.branch}`
  switch (merge.kind) {
    case 'synced': return { source, status: '已同步' }
    case 'merged': return { source, status: '已合入' }
    case 'unmerged': return { source, status: `未合入 ${merge.count}` }
  }
}

function DockMore({ registration, summary, parent, busy, onAction }: {
  registration: DockRegistration
  summary: DockSummary
  parent?: string
  busy: boolean
  onAction: (action: DockAction) => void
}) {
  const [open, setOpen] = useState(false)
  const { id, path } = registration
  const linked = summary.linkedWorktree === true
  const labels = open && linked ? worktreeLabels(summary.sourceDockId, summary.merge, true) : null
  function choose(action: DockAction) {
    setOpen(false)
    onAction(action)
  }
  return <>
    <NierButton className="dock-item__more" variant="quiet" aria-label={id + ' 更多操作'}
      disabled={busy} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Ellipsis aria-hidden="true" size={22} />
    </NierButton>
    {open && <MobileSheet title="Dock 操作" className="dock-options" onClose={() => setOpen(false)}>
      <div className="dock-source-heading"><DockIcon summary={summary} /><code>{id}</code></div>
      <code className="dock-item__path">{path}</code>
      {linked && labels && summary.merge.kind !== 'unset' && <p>
        {labels.source}
        {summary.merge.kind === 'unavailable' && summary.sourceDockId && '：' + summary.sourceDockId}
        {labels.status && ' · ' + labels.status}
      </p>}
      <div className="dock-group__menu">
        {linked && <NierButton onClick={() => choose({ kind: 'source', target: { id, sourceDockId: summary.sourceDockId }, candidates: summary.sourceCandidates })}>设置来源 Dock</NierButton>}
        <NierButton onClick={() => choose({ kind: 'membership', target: registration })}>调整分组</NierButton>
        {summary.repository && <NierButton disabled={!parent} onClick={() => parent && choose({ kind: 'worktree', source: registration, parent })}>创建 Worktree</NierButton>}
        <NierButton variant="danger" onClick={() => choose({ kind: 'remove', target: registration, linked })}>
          {linked ? '删除 Worktree' : '取消登记'}
        </NierButton>
      </div>
    </MobileSheet>}
  </>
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
  const [sorting, setSorting] = useState(false)
  const arranging = mobile && sorting
  const normalizedQuery = arranging ? '' : query.trim().toLocaleLowerCase()
  const showHandles = mobile ? arranging : !normalizedQuery
  useMobileBack(active && arranging, () => setSorting(false))
  useEffect(() => { if (!mobile) setSorting(false) }, [mobile])
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const [agentDock, setAgentDock] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [location, setLocation] = useState<Location | null>(null)
  const locatedRow = useRef<HTMLLIElement>(null)
  const feedbackRef = useRef<HTMLParagraphElement>(null)
  const orderFocus = useRef<{ kind: 'group' | 'dock' | 'heading'; id: string; keyboard: boolean } | null>(null)

  // 当前进入的 Dock；顶层 tab 往返期间保持，返回列表时才清除。
  const [openRegistration, setOpenDock] = useState<DockRegistration | null>(null)
  const openDock = openRegistration?.path ?? null
  const [initialReader, setInitialReader] = useState(selectedReaderLocation)
  const { list, setList, summaries, progress, refresh } = useDockCatalog(
    active && openDock === null, ordering || dialog !== null, watch.docks,
  )
  const docks = list?.docks ?? null
  // Count the full registry, even when a search or a pending batch hides the other match.
  const duplicateNames = useMemo(() => {
    if (!mobile || !docks) return
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const dock of docks) {
      const name = dockDisplayName(dock.id)
      if (seen.has(name)) duplicates.add(name)
      else seen.add(name)
    }
    return duplicates
  }, [mobile, docks])
  const creation = list?.creation
  useEffect(() => {
    if (!list || readRecent(collapseKey, 'groups') !== undefined) return
    const old = readRecent('dock-group-collapse', 'groups')
    const ids = Array.isArray(old) ? list.groups.filter(group => old.includes(group.name)).map(group => group.id) : []
    if (Array.isArray(old) && old.includes('')) ids.push('')
    writeRecent(collapseKey, 'groups', ids, 1)
    if (ids.length) setCollapsed(new Set(ids))
  }, [list])
  const listFailure = progress.kind === 'failed' && progress.source === 'list' ? progress.message : null
  const loading = progress.kind === 'registry' || progress.kind === 'loading'
  const busy = loading || ordering
  const canOrder = progress.kind === 'ready' && !ordering
  const destination = location && docks?.find(dock => dock.id === location.id)
  const locationReady = destination && summaries.has(destination.path) &&
    (location?.focus === 'open' || !busy)
  const [restorePending, setRestorePending] = useState(initialReader !== null)
  const roster = useRef<HTMLUListElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const removedSection = useRef<number | null>(null)
  const returnTo = useRef<{ id: string; top: number; button?: HTMLButtonElement } | null>(null)
  useLayoutEffect(() => {
    if (openDock !== null) {
      window.scrollTo({ top: 0 })
      return
    }
    const origin = returnTo.current
    if (!origin) return
    returnTo.current = null
    if (origin.button) {
      // The first registry refresh can remount this row in a different group.
      if (origin.button.isConnected || document.activeElement !== document.body) return
    } else {
      window.scrollTo({ top: origin.top })
    }
    const button = roster.current?.querySelector<HTMLButtonElement>(`[data-dock-id="${CSS.escape(origin.id)}"] .dock-item__open`)
    if (button && !origin.button) returnTo.current = { ...origin, button }
    const group = !button && list?.docks.find(dock => dock.id === origin.id)
    const heading = group && roster.current?.querySelector<HTMLButtonElement>(`[data-group-id="${CSS.escape(group.groupId ?? '')}"] .dock-group__toggle:enabled`)
    const target = button ?? (heading || search.current)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView?.({ block: 'nearest' })
  }, [openDock, list])

  useLayoutEffect(() => {
    // Native dialog close restores focus but not the row's position after a layout change.
    if (!agentDock && roster.current?.contains(document.activeElement)) {
      document.activeElement?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [agentDock])

  useEffect(() => {
    const row = locatedRow.current
    if (!active || !location || !locationReady) return
    if (location.focus === 'membership' || (mobile && location.focus === 'source')) {
      // A move remounts the row under its new group. Never expand a collapsed destination.
      const control = row?.querySelector<HTMLButtonElement>(mobile ? '.dock-item__more' : '.entity-group-button') ??
        roster.current?.querySelector<HTMLButtonElement>(`[data-group-id="${CSS.escape(destination.groupId ?? '')}"] .dock-group__toggle`)
      control?.focus({ preventScroll: true })
      control?.scrollIntoView?.({ block: 'nearest' })
      setLocation(null)
      return
    }
    if (!row) return
    row.querySelector<HTMLButtonElement>(`.dock-item__${location.focus}`)?.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: location.focus === 'open' ? 'center' : 'nearest' })
    const timeout = window.setTimeout(() => setLocation(null), 1800)
    return () => window.clearTimeout(timeout)
  }, [active, location, locationReady, destination, mobile])

  useLayoutEffect(() => {
    const index = removedSection.current
    if (index === null || dialog) return
    removedSection.current = null
    if (!active) return
    // An empty group has no member to return to. Prefer its next neighbour, then the previous one.
    const headings = roster.current?.querySelectorAll<HTMLButtonElement>('.dock-group__toggle:enabled')
    const control = headings?.[index] ?? headings?.[index - 1] ??
      roster.current?.querySelector<HTMLButtonElement>('.dock-item__open') ?? search.current
    control?.focus({ preventScroll: true })
    control?.scrollIntoView?.({ block: 'nearest' })
  }, [active, dialog])

  useLayoutEffect(() => {
    const target = orderFocus.current
    if (!target || busy) return
    orderFocus.current = null
    if (!active || openDock || normalizedQuery || dialog || agentDock) return
    // A refresh can remount the source or remove it. Don't steal focus from another action.
    if (document.activeElement !== document.body && !document.activeElement?.matches('.dock-item__handle')) return
    const key = CSS.escape(target.id)
    const row = roster.current?.querySelector(target.kind === 'dock' ? `[data-dock-id="${key}"]` : `[data-group-id="${key}"]`)
    const selector = target.kind === 'heading' ? '.dock-group__toggle'
      : target.kind === 'group' ? '.dock-group__heading .dock-item__handle:enabled' : '.dock-item__handle:enabled'
    const control = row?.querySelector<HTMLButtonElement>(selector) ?? feedbackRef.current?.querySelector('button') ??
      row?.querySelector<HTMLButtonElement>(target.kind === 'dock' ? '.dock-item__open' : '.dock-group__toggle') ?? feedbackRef.current
    control?.focus({ preventScroll: true })
    if (target.keyboard || !row) control?.scrollIntoView?.({ block: 'nearest' })
  }, [active, busy, openDock, normalizedQuery, dialog, agentDock, list, feedback])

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

  function applyOrder(current: DockList) {
    // A write response may include registrations from another client.
    if (current.docks.length !== summaries.size || current.docks.some(dock => {
      const summary = summaries.get(dock.path)
      return !summary || (summary.linkedWorktree && summary.sourceDockId !== dock.sourceDockId)
    })) void refresh(current)
    else setList(current)
  }

  function finishDialog(current: DockList, message: string, locateId?: string) {
    setDialog(null)
    setFeedback({ kind: 'success', text: message })
    if (locateId) {
      setQuery('')
      const group = current.docks.find(dock => dock.id === locateId)?.groupId ?? ''
      if (collapsed.has(group)) toggleGroup(group)
      setLocation({ id: locateId, focus: 'open' })
    } else if (dialog?.kind === 'manage-group' && !current.groups.some(group => group.id === dialog.group.id)) {
      const index = sections.findIndex(section => section.group?.id === dialog.group.id)
      const member = sections[index]?.items[0]?.registration
      if (member && current.docks.some(dock => dock.id === member.id)) setLocation({ id: member.id, focus: 'membership' })
      else removedSection.current = index
    } else if (dialog?.kind === 'source' || dialog?.kind === 'membership') {
      setLocation({ id: dialog.target.id, focus: dialog.kind })
    }
    if (current !== list) {
      announceGroupChange()
      if (dialog?.kind === 'new-group' || dialog?.kind === 'manage-group' || dialog?.kind === 'membership') applyOrder(current)
      else void refresh(current)
    }
  }

  function toggleGroup(name: string) {
    const next = new Set(collapsed)
    if (!next.delete(name)) next.add(name)
    setCollapsed(next)
    writeRecent(collapseKey, 'groups', [...next], 1)
  }

  async function move(move: DockMove, keyboard: boolean) {
    if (!canOrder || !list || normalizedQuery) return
    const order = dockOrder(list, move)
    if (!order) return
    setOrdering(true)
    setLocation(null)
    setFeedback(null)
    const result = order.kind === 'group' ? await saveGroupOrder(order.order)
      : order.kind === 'append' ? await saveDockGroup({ id: order.id, groupId: order.groupId })
        : await saveDockOrder(order.ids, order.change)
    setOrdering(false)
    if (result.kind !== 'ok') {
      const origin: OrderOrigin = { kind: move.kind === 'group' ? 'group' : 'dock', id: move.id }
      orderFocus.current = { ...origin, keyboard }
      const text = result.kind === 'rejected' && result.code === 'group-not-found' ? '目标分组已不存在。'
        : result.kind === 'rejected' && result.code === 'invalid-dock-order' ? 'Dock 或分组顺序已变化。'
          : describeDockFailure(result, '排序')
      setFeedback({ kind: 'error', text, origin })
      void refresh()
      return
    }
    applyOrder(result)
    announceGroupChange()
    orderFocus.current = order.kind === 'append'
      ? { kind: 'heading', id: order.groupId ?? '', keyboard }
      : { kind: order.kind, id: move.id, keyboard }
    if (order.kind === 'dock') {
      setFeedback({ kind: 'success', text: `已调整顺序：${move.id} 移至第 ${order.ids.indexOf(move.id) + 1} 位。` })
    }
  }

  function badgeFor(summary: DockSummary) {
    if (summary.error !== undefined) return null
    if (!summary.repository) return null
    return (
      <>
        {!summary.linkedWorktree && <GitAheadIndicator sync={summary.sync} />}
        {summary.conflict && <span className="dock-item__conflict">冲突</span>}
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
  for (const dock of docks ?? []) {
    registeredPaths.add(dock.path)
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
  const grouped = !!list?.groups.length
  const sections = grouped && list ? orderedSections(list, visibleDocks, item => item.registration.group, !!normalizedQuery) : []

  const incomplete = progress.kind === 'failed' && progress.source === 'overview' && docks && summaries.size < docks.length
  const origin = feedback?.kind === 'error' ? feedback.origin : null
  const inline = origin?.kind === 'group' ? sections.some(section => (section.group?.id ?? '') === origin.id)
    : origin && visibleDocks.some(({ registration }) => registration.id === origin.id &&
      (normalizedQuery || !grouped || !collapsed.has(registration.groupId ?? '')))
  const notice = feedback && (
    <p ref={feedbackRef} tabIndex={-1} className="dock-feedback" data-testid="dock-feedback" data-kind={feedback.kind}
      role={feedback.kind === 'error' ? 'alert' : 'status'}>
      {feedback.text}
      {feedback.kind === 'error' && (progress.kind === 'registry' ? '正在重新读取列表…' : progress.kind === 'failed' ? <>
        <span>{progress.message}</span>
        <NierButton onClick={() => {
          orderFocus.current = { ...feedback.origin, keyboard: true }
          void refresh()
        }}>重新读取列表</NierButton>
      </> : '已重新读取列表，请核对顺序。')}
    </p>
  )

  function renderDock({ registration, summary }: { registration: DockRegistration; summary: DockSummary }) {
    const { id, path } = registration
    const linked = summary.linkedWorktree === true
    const sourceDockId = linked ? summary.sourceDockId : undefined
    const labels = linked ? worktreeLabels(sourceDockId, summary.merge) : null
    const name = dockDisplayName(id)
    const mergeNotice = linked && summary.merge.kind === 'unavailable' ? labels?.source : labels?.status
    const removeLabel = linked ? '删除 Worktree' : '取消登记'
    const highlighted = location?.id === id
    const kind = linked ? `Worktree · ${summary.branch ?? 'HEAD（已分离）'}` : summary.repository ? 'Git 主工作树' : '普通目录'
    return (
      <li
        key={id}
        ref={highlighted ? locatedRow : undefined}
        className="dock-item"
        data-testid="dock-item"
        data-dock-path={path}
        data-dock-id={id}
        data-linked-worktree={linked || undefined}
        data-highlighted={highlighted && location.focus !== 'membership' || undefined}
      >
        {showHandles && (
          <DockOrderHandle kind="dock" id={id} disabled={!active || !canOrder || ((docks?.length ?? 0) < 2 && sections.length < 2)} onMove={move} />
        )}
        <div className="dock-item__body">
          <button
            type="button"
            className="dock-item__open"
            aria-label={`浏览 ${path}`}
            aria-description={summary.error !== undefined ? '状态不可用' : summary.conflict ? kind + '，存在冲突' : kind}
            title={path}
            data-testid="open-dock"
            disabled={ordering || arranging}
            onBlur={event => { if (event.relatedTarget && returnTo.current?.button === event.currentTarget) returnTo.current = null }}
            onClick={() => { returnTo.current = { id, top: window.scrollY }; setLocation(null); setOpenDock(registration) }}
          >
            <span className="dock-item__marker"><DockIcon summary={summary} /></span>
            <span className="dock-item__identity">
              {linked && (
                <strong className="dock-item__branch">
                  <span className="dock-item__tag">WT</span>
                  {summary.branch ?? 'HEAD（已分离）'}
                </strong>
              )}
              <span className="dock-item__name">{name}</span>
              {(!mobile || (duplicateNames?.has(name) && name !== id)) && <code>{id}</code>}
              {!mobile && <span className="dock-item__path">{path}</span>}
              {mobile && <span className="dock-item__status">
                {linked && summary.merge.kind !== 'merged' && mergeNotice && (
                  <span className="dock-item__merge" data-kind={summary.merge.kind}>{mergeNotice}</span>
                )}
                {badgeFor(summary)}
              </span>}
            </span>
            {!mobile && <span className="dock-item__status">{badgeFor(summary)}</span>}
          </button>
          {summary.error !== undefined && (
            <details className="dock-item__error">
              <summary ref={keepRowFocus} data-testid="dock-badge" aria-label={`待提交状态不可用：${summary.error}`} title={summary.error}>状态不可用</summary>
              <p>{summary.error}</p>
            </details>
          )}
          {!mobile && linked && labels && (
            <div className="dock-item__comparison">
              <button
                type="button"
                ref={keepRowFocus}
                className="dock-item__source"
                title={sourceDockId}
                aria-haspopup="dialog"
                disabled={busy}
                onClick={() => openDialog({ kind: 'source', target: { id, sourceDockId }, candidates: summary.sourceCandidates })}
              >
                {labels.source}
              </button>
              {labels.status && <span className="dock-item__merge" data-kind={summary.merge.kind}>{labels.status}</span>}
            </div>
          )}
        </div>
        {!arranging && <div className="dock-item__actions">
          {!mobile && <GroupTrigger name={id} group={registration.group?.name} disabled={busy}
            onClick={() => openDialog({ kind: 'membership', target: registration })} />}
          <NierButton
            data-testid="dock-launch-agent"
            aria-label={`从 ${path} 发起 Agent`}
            title={`从 ${path} 发起 Agent`}
            disabled={ordering}
            onClick={() => setAgentDock(id)}
          >
            发起 Agent
          </NierButton>
          {mobile ? <DockMore registration={registration} summary={summary} parent={parent} busy={busy} onAction={openDialog} /> : <>
          {summary.repository && (
            <NierButton
              ref={keepRowFocus}
              aria-label={`创建 Worktree ${path}`}
              title={parent ? `从 ${id} 的当前 HEAD 创建 Worktree` : '请先配置 core.roots.dock_parent'}
              disabled={busy || !parent}
              onClick={() => parent && openDialog({ kind: 'worktree', source: registration, parent })}
            >
              创建 Worktree
            </NierButton>
          )}
          <NierButton
            key={removeLabel}
            ref={keepRowFocus}
            variant="danger"
            aria-label={`${removeLabel} ${path}`}
            title={`${removeLabel} ${path}`}
            disabled={busy}
            onClick={() => openDialog({ kind: 'remove', target: registration, linked })}
          >
            {removeLabel}
          </NierButton>
          </>}
        </div>}
        {origin?.kind === 'dock' && origin.id === id && notice}
      </li>
    )
  }

  const actions = <>
    {mobile && <NierButton disabled={!canOrder} onClick={() => { setLocation(null); setSorting(true) }}>整理排序</NierButton>}
    <NierButton disabled={busy || !list} onClick={() => openDialog({ kind: 'new-group' })}>新建分组</NierButton>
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
      {mobile ? <MobileHeader title={arranging ? '整理排序' : 'Dock'} more={!arranging && actions}
        primary={arranging && <NierButton variant="quiet" disabled={ordering} onClick={() => setSorting(false)}>完成</NierButton>} /> : (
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

      {!inline && notice}

      <div className="nier-sheet docks__catalog">
        {!arranging && <div className="docks__toolbar">
          <h2 className="docks__heading">
            {!mobile && '已登记的目录'}
            <span className="docks__count" aria-live="polite">
              {docks === null ? '—' : progress.kind === 'loading' ? `已加载 ${progress.loaded} / ${docks.length}`
                : incomplete ? `已显示 ${summaries.size} / ${docks.length}`
                : `${visibleDocks.length} / ${docks.length}`}
              {normalizedQuery && (progress.kind === 'loading' || incomplete) && ` · 匹配 ${visibleDocks.length}`}
            </span>
          </h2>
          <label className="docks__search">
            {mobile ? <Search aria-hidden="true" size={20} /> : <span>查找 Dock</span>}
            <input ref={search} aria-label="查找 Dock" className="dock-form__input" type="search" value={query} disabled={ordering} onChange={event => setQuery(event.target.value)} placeholder="名称、ID 或路径" />
          </label>
        </div>}

        {listFailure !== null && !origin && (
          <p className="dock-error" data-testid="dock-list-error" role="alert">
            {listFailure}
          </p>
        )}

        {progress.kind === 'failed' && progress.source === 'overview' && !origin && (
          <p className="dock-error" data-testid="dock-overview-error" role="alert">
            {progress.message}
          </p>
        )}

        {docks !== null &&
          (docks.length === 0 && !grouped && !normalizedQuery ? (
            <p className="docks__message" data-testid="dock-empty">
              尚未登记 Dock。登记服务器上的已有目录，或新建一个工作目录。
            </p>
          ) : (sections.length > 0 || visibleDocks.length > 0 || (normalizedQuery && progress.kind === 'ready')) && (
            <ul ref={roster} className="dock-list" data-flat={!grouped || undefined} data-testid="dock-list" aria-busy={busy}>
              {normalizedQuery && visibleDocks.length === 0 && <li className="docks__message">没有匹配的目录。<NierButton onClick={() => { setQuery(''); search.current?.focus() }}>清除搜索</NierButton></li>}
              {grouped ? sections.map(({ group, items, total }) => {
                const key = group?.id ?? ''
                const expanded = Boolean(normalizedQuery) || !collapsed.has(key)
                return (
                  <li className="dock-group" key={key} data-group-name={group?.name ?? ''} data-group-id={key}>
                    <div className="dock-group__heading">
                      {showHandles && (
                        <DockOrderHandle kind="group" id={key} label={group?.name === '未分组' ? '组：未分组' : group?.name ?? '未分组'} disabled={!active || !canOrder || sections.length < 2} onMove={move} />
                      )}
                      <button type="button" className="dock-group__toggle" aria-expanded={expanded}
                        disabled={ordering || Boolean(normalizedQuery)} onClick={() => toggleGroup(key)}>
                        <GroupMark style={group?.style} />
                        <span>{group ? (mobile && group.name !== '未分组' ? group.name : '组：' + group.name) : '未分组'}</span>
                        <span className="docks__count">{items.length}{total !== undefined && ` / ${total}`}</span>
                      </button>
                      {group && !arranging && <button type="button" className="dock-group__more" disabled={busy} aria-haspopup="dialog"
                        aria-label={group.name + ' 更多操作'} onClick={() => openDialog({ kind: 'manage-group', group })}>
                        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
                          <circle cx="4" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="16" cy="10" r="1.6" />
                        </svg>
                      </button>}
                    </div>
                    {origin?.kind === 'group' && origin.id === key && notice}
                    {expanded && <ul className="dock-group__members">
                      {items.map(renderDock)}
                      {group && !items.length && !arranging && <li className="dock-group__empty">
                        <NierButton variant="quiet" disabled={busy} onClick={() => openDialog({ kind: 'register', group, fromEmpty: true })}>登记已有目录</NierButton>
                        <NierButton variant="quiet" disabled={busy || !creation?.available} onClick={() => openDialog({ kind: 'create', group, parent, fromEmpty: true })}>新建 Dock</NierButton>
                      </li>}
                    </ul>}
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

      {dialog && <DockDialog key={dialog.kind} action={dialog} list={list} summaries={summaries}
        refreshing={progress.kind === 'registry'} listFailure={listFailure} onStale={() => {
          if (dialog.kind === 'manage-group') removedSection.current ??= sections.findIndex(section => section.group?.id === dialog.group.id)
          void refresh()
        }}
        onAction={openDialog} onClose={() => setDialog(null)} onDone={finishDialog} />}
      {launchDialog}
    </section>
  )
}
