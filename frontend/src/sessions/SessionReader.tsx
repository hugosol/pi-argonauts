import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ConsoleMarkdown } from '../agents/ConsoleMarkdown'
import { NierButton } from '../app/NierButton'
import { observeVisualViewport, useIsMobile } from '../app/viewport'
import {
  fetchSessionConversation, replyToSession,
  type ResendStatus, type SessionConversation, type SessionMessage, type SessionTarget,
} from '../controllers/agentController'
import type { SessionFeed, SessionView } from './sessionFeed'
import { sortByTier } from './sessionOrdering'
import { STATE_LABELS } from './SessionsPanel'
import { useSessionFeedSnapshot } from './useSessionFeed'
import './session-reader.css'

const PAGE_SIZE = 40
const RECEIPTS = {
  pending: '正在提交…',
  submitted: '已提交。消息保存后才会显示在对话中。',
  rejected: '未提交。原生会话拒绝了这条回复。',
  unavailable: '未提交。当前无法向此会话投递，请刷新并检查接入状态。',
  unknown: '提交结果不确定。请先核对对话，页面不会自动重发。',
}

type Draft = { text: string; revision: number; receipt?: ResendStatus | 'pending' }
type Bookmark = {
  limit: number
  from?: string
  anchor?: { id: string; offset: number; scrollTop: number }
}
type Reading =
  | { kind: 'loading'; page?: SessionConversation }
  | { kind: 'ready'; page: SessionConversation }
  | { kind: 'failed'; page?: SessionConversation; message: string }

type ReaderProps = {
  target: SessionTarget | null
  feed: SessionFeed
  onSelect: (target: SessionTarget | null) => void
}

function registration(sessions: SessionView[], target: SessionTarget) {
  return sessions.find(session => session.harness === target.harness && session.sessionId === target.sessionId)
}

function stateLabel(session?: SessionView) {
  if (!session?.online) return '已离线'
  return session.state ? STATE_LABELS[session.state] : '状态同步中…'
}

// Keep only reading coordinates and unsent input across selections, never a second transcript.
export function SessionReader({ feed, target, onSelect }: ReaderProps) {
  const [positions] = useState(() => new Map<string, Bookmark>())
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  if (!target) return null
  const key = JSON.stringify([target.harness, target.sessionId])
  const draft = drafts[key] ?? { text: '', revision: 0 }

  function edit(text: string) {
    setDrafts(current => ({ ...current, [key]: {
      text, revision: draft.revision + 1, receipt: draft.receipt === 'pending' ? 'pending' : undefined,
    } }))
  }

  async function send() {
    if (!target || draft.receipt === 'pending' || !draft.text.trim()) return
    setDrafts(current => ({ ...current, [key]: { ...draft, receipt: 'pending' } }))
    const receipt = await replyToSession(target, draft.text)
    setDrafts(current => {
      const latest = current[key]
      const clear = receipt === 'submitted' && latest.revision === draft.revision
      return { ...current, [key]: { ...latest, receipt, text: clear ? '' : latest.text } }
    })
  }

  return <ReaderPage feed={feed} target={target} onSelect={onSelect}>
    <Conversation key={key} sessionKey={key} positions={positions} feed={feed} target={target}
      draft={draft} edit={edit} send={send} />
  </ReaderPage>
}

function ReaderPage({ feed, target, onSelect, children }: ReaderProps & { target: SessionTarget; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const menu = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const mobile = useIsMobile()
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const expanded = mobile ? drawer : !collapsed
  const { sessions, connection } = useSessionFeedSnapshot(feed)
  const selected = registration(sessions, target)
  const ordered = useMemo(() => expanded ? sortByTier(sessions) : [], [expanded, sessions])

  useLayoutEffect(() => {
    const page = dialog.current!
    page.showModal()
    const stop = observeVisualViewport(page, 'session-reader', () => {
      if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.scrollIntoView?.({ block: 'nearest' })
    })
    return () => { stop?.(); page.close() }
  }, [])

  useLayoutEffect(() => {
    if (!mobile) setDrawer(false)
    else (drawer ? close : menu).current?.focus({ preventScroll: true })
  }, [mobile, drawer])

  function dismiss() {
    setDrawer(false)
  }

  return <dialog ref={dialog} className="session-reader" aria-label="原生会话阅读器"
    data-harness={target.harness} data-session-id={target.sessionId}
    onCancel={event => { event.preventDefault(); if (drawer) dismiss(); else onSelect(null) }}>
    <header className="session-reader-toolbar" inert={drawer}>
      <NierButton onClick={() => onSelect(null)}>返回</NierButton>
      <NierButton ref={menu} aria-expanded={expanded} aria-controls="session-reader-sidebar"
        onClick={() => mobile ? setDrawer(true) : setCollapsed(!collapsed)}>
        {mobile ? '切换会话' : collapsed ? '展开侧栏' : '收起侧栏'}
      </NierButton>
      <div className="session-reader-heading">
        <h1>{selected?.displayName ?? target.displayName}</h1>
        <span>{target.harness}</span>
        <span aria-live="polite" data-state={selected?.online ? selected.state : undefined}>
          {connection === 'live' ? stateLabel(selected) : '状态连接已中断'}
        </span>
        <code title={target.sessionId}>{target.sessionId}</code>
      </div>
    </header>
    <div className="session-reader-body">
      {drawer && <div className="session-reader-backdrop" aria-hidden="true" onClick={dismiss} />}
      {expanded && <nav id="session-reader-sidebar" className="session-reader-sidebar" aria-label="当前会话">
        <header><h2>当前会话</h2>{mobile && <NierButton ref={close} aria-label="关闭会话列表" onClick={dismiss}>关闭</NierButton>}</header>
        {sessions.length === 0 && <p>暂无接入会话。</p>}
        {ordered.map(session => {
          const { harness, sessionId, displayName } = session
          return <NierButton variant="quiet" key={JSON.stringify([harness, sessionId])} disabled={!harness}
            data-session-id={sessionId} data-harness={harness} aria-current={session === selected ? 'page' : undefined}
            onClick={() => {
              if (harness && session !== selected) onSelect({ harness, sessionId, displayName })
              if (mobile) dismiss()
            }}>
            <strong>{displayName}</strong>
            {displayName !== sessionId && <code title={sessionId}>{sessionId}</code>}
            <span>{harness ?? '未知'}</span><span data-state={session.online ? session.state : undefined}>{stateLabel(session)}</span>
          </NierButton>
        })}
      </nav>}
      <section className="session-reader-conversation" inert={drawer} aria-label="所选对话">{children}</section>
    </div>
  </dialog>
}

type ConversationProps = {
  sessionKey: string
  positions: Map<string, Bookmark>
  feed: SessionFeed
  target: SessionTarget
  draft: Draft
  edit: (text: string) => void
  send: () => void
}

function Conversation({ sessionKey, positions, feed, target, draft, edit, send }: ConversationProps) {
  const [bookmark] = useState<Bookmark>(() => positions.get(sessionKey) ?? { limit: PAGE_SIZE })
  const [reading, setReading] = useState<Reading>({ kind: 'loading' })
  const pending = useRef<AbortController | null>(null)
  const snapshot = useSessionFeedSnapshot(feed)
  const selected = registration(snapshot.sessions, target)
  const { page } = reading

  const read = useCallback(async () => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    setReading(previous => ({ kind: 'loading', page: previous.page }))
    const result = await fetchSessionConversation(target, bookmark.limit, bookmark.from, request.signal)
    if (request.signal.aborted) return
    pending.current = null
    if (result.kind === 'ok') {
      bookmark.from = result.value.messages[0]?.id
      setReading({ kind: 'ready', page: result.value })
    } else {
      const message = result.kind === 'rejected' ? result.message : '无法读取对话，请检查连接后刷新。'
      setReading(previous => ({ kind: 'failed', message, page: previous.page?.messages.length ? previous.page : undefined }))
    }
  }, [target, bookmark])

  useLayoutEffect(() => {
    positions.set(sessionKey, bookmark)
    let previous = feed.getSnapshot()
    let delayed: number | undefined
    let active = true
    // Avoid starting I/O for a selection discarded in the same commit (including StrictMode remounts).
    queueMicrotask(() => { if (active && !pending.current) void read() })
    const unsubscribe = feed.subscribe(() => {
      const before = previous
      const next = feed.getSnapshot()
      previous = next
      if (next.connection !== 'live') return
      const last = registration(before.sessions, target)
      const current = registration(next.sessions, target)
      if (before.connection === 'live' && current?.online === last?.online && current?.state === last?.state &&
          current?.roundSequence === last?.roundSequence && current?.deliverable === last?.deliverable) return
      void read()
      window.clearTimeout(delayed)
      if (current?.online && current.state === 'awaiting-input' &&
          (last?.state !== current.state || last.roundSequence !== current.roundSequence)) {
        delayed = window.setTimeout(read, 500)
      }
    })
    function visible() { if (document.visibilityState === 'visible') void read() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      active = false
      unsubscribe()
      document.removeEventListener('visibilitychange', visible)
      window.clearTimeout(delayed)
      pending.current?.abort()
      pending.current = null
    }
  }, [bookmark, feed, positions, read, sessionKey, target])

  const reason = snapshot.connection !== 'live' ? '状态连接已中断，仅可阅读。'
    : !selected?.online ? '会话已离线，仅可阅读。'
    : !selected.deliverable ? '此会话当前不可投递，仅可阅读。'
    : reading.kind === 'failed' ? '未能核验对话，暂不能发送。'
    : !page ? '正在读取对话…' : null
  return <>
    <div className="session-reader-actions">
      {page?.hasMore && <NierButton disabled={reading.kind === 'loading'} onClick={() => {
        bookmark.limit = Math.max(bookmark.limit, page.messages.length) + PAGE_SIZE
        void read()
      }}>加载更早消息</NierButton>}
      <NierButton variant="quiet" onClick={() => void read()}>刷新</NierButton>
    </div>
    {reading.kind === 'failed' && <div className="session-reader-error" role="alert">
      <span>{reading.message}</span>{page && <span>下方为上次读取的内容。</span>}
    </div>}
    <Transcript page={page} bookmark={bookmark} loading={reading.kind === 'loading'} />
    <div className="session-reader-reply nier-form">
      <textarea aria-label="回复" readOnly={!!reason} rows={2} placeholder={reason ?? '输入回复，回车换行'}
        value={draft.text} onChange={event => edit(event.target.value)} />
      <NierButton variant="primary" disabled={!!reason || reading.kind !== 'ready' || draft.receipt === 'pending' || !draft.text.trim()} onClick={send}>发送</NierButton>
      <p>{reason ?? '回复将发往原生会话的当前活动分支。'}</p>
      {draft.receipt && <p role="status" data-receipt={draft.receipt}>{RECEIPTS[draft.receipt]}</p>}
    </div>
  </>
}

const Transcript = memo(function Transcript({ page, bookmark, loading }: {
  page?: SessionConversation; bookmark: Bookmark; loading: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!page) return
    const { messages } = page
    const region = viewport.current!
    const list = content.current!
    const rows = list.children
    function remember() {
      if (!rows.length || region.scrollHeight - region.clientHeight - region.scrollTop <= 4) {
        bookmark.anchor = undefined
        return
      }
      // Find the message crossing the top edge without walking the entire loaded history on scroll.
      const top = region.getBoundingClientRect().top
      let low = 0
      let high = rows.length - 1
      while (low < high) {
        const middle = (low + high) >>> 1
        if (rows[middle].getBoundingClientRect().bottom <= top) low = middle + 1
        else high = middle
      }
      bookmark.anchor = { id: messages[low].id, offset: rows[low].getBoundingClientRect().top - top, scrollTop: region.scrollTop }
    }
    function restore() {
      const anchor = bookmark.anchor
      if (!anchor) {
        region.scrollTop = region.scrollHeight
        return
      }
      const row = rows[messages.findIndex(message => message.id === anchor.id)]
      if (row) region.scrollTop += row.getBoundingClientRect().top - region.getBoundingClientRect().top - anchor.offset
      else {
        region.scrollTop = anchor.scrollTop
        remember()
      }
    }
    restore()
    region.addEventListener('scroll', remember)
    const observer = new ResizeObserver(restore)
    observer.observe(region)
    observer.observe(list)
    return () => { region.removeEventListener('scroll', remember); observer.disconnect() }
  }, [bookmark, page])
  return <div className="session-reader-messages" tabIndex={0} role="region" aria-label="对话正文" aria-busy={loading} ref={viewport}>
    <div className="session-reader-list" ref={content}>
      {page?.messages.map(message => <Message key={message.id} {...message} />)}
    </div>
    {page?.messages.length === 0 && <p className="console-transcript-empty">暂无对话消息。</p>}
    {!page && loading && <p className="console-transcript-empty">正在读取对话…</p>}
  </div>
})

function messageBody({ role, text, images }: SessionMessage) {
  const renderText = (value: string, key: number) => role === 'user'
    ? <p key={key} className="console-user-text">{value}</p>
    : <ConsoleMarkdown key={key} text={value} />
  if (!images?.length) return renderText(text, 0)
  const parts = []
  let start = 0
  for (const { offset, src } of images) {
    if (offset > start) parts.push(renderText(text.slice(start, offset), parts.length))
    parts.push(<img key={parts.length} className="console-picture" loading="lazy" src={src} alt="会话图片" />)
    start = offset
  }
  if (start < text.length) parts.push(renderText(text.slice(start), parts.length))
  return parts
}

const Message = memo(function Message(message: SessionMessage) {
  const { id, role, timestamp } = message
  const date = timestamp == null ? null : new Date(timestamp)
  const label = role === 'user' ? '用户' : '助手'
  return <article className="console-message" data-role={role} data-message-id={id} aria-label={label}>
    <header>{label}{date && Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN')}</time>}</header>
    {messageBody(message)}
  </article>
})
