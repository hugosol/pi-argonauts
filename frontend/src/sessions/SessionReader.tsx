import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, MessagesSquare } from 'lucide-react'
import { useReplyHeight } from './useReplyHeight'
import { MobileComposer } from './MobileComposer'
import { MobileReaderHeader } from './MobileReaderHeader'
import { ViewerRemoval } from './ViewerRemoval'
import { ContextMeter, exactTokens } from '../agents/ContextMeter'
import { PictureRevision } from '../agents/LocalPicture'
import { HostFlag } from '../suites/SuiteUnit'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import {
  fetchAnnotatedBranch, fetchSessionConversation, type SessionConversation, type SessionTarget,
} from '../controllers/agentController'
import type { ConnectionStatus, SessionFeed, SessionView } from './sessionFeed'
import { findSession, type Viewer } from './useViewer'
import { STATE_LABELS } from './SessionsPanel'
import { useSessionFeedSnapshot } from './useSessionFeed'
import { Transcript, type Bookmark } from './ReaderTranscript'
import type { Annotations, Editing } from './ReaderQuestion'
import './session-reader.css'
import './reader-prose.css'

const PAGE_SIZE = 40
const RECEIPTS = {
  pending: '正在提交…',
  submitted: '已提交。消息保存后才会显示在对话中。',
  rejected: '未提交。原生会话拒绝了这条回复。',
  unavailable: '未提交。当前无法向此会话投递，请刷新并检查接入状态。',
  unknown: '提交结果不确定。请先核对对话，页面不会自动重发。',
}

type Reading =
  | { kind: 'loading'; page?: SessionConversation }
  | { kind: 'ready'; page: SessionConversation }
  | { kind: 'failed'; page?: SessionConversation; message: string }

type ReaderProps = { feed: SessionFeed; viewer: Viewer; active: boolean }

function SessionStatus({ connection, session }: { connection: ConnectionStatus; session?: SessionView }) {
  if (connection !== 'live') return <span>状态未知</span>
  if (!session?.online) return <span>未接入</span>
  return <>
    <span className="session-reader-connected">已接入</span>
    <span data-state={session.state}>{session.state ? STATE_LABELS[session.state] : '状态同步中…'}</span>
  </>
}

export function SessionReader({ feed, viewer, active }: ReaderProps) {
  const mobile = useIsMobile()
  const [positions] = useState(() => new WeakMap<SessionTarget, Bookmark>())
  const [collapsed, setCollapsed] = useState(false)
  if (!active || !viewer.selected) return null
  return <ReaderPage feed={feed} viewer={viewer} target={viewer.selected} positions={positions} mobile={mobile}
    collapsed={collapsed} toggle={() => setCollapsed(value => !value)} />
}

type ReaderPageProps = {
  feed: SessionFeed
  viewer: Viewer
  target: SessionTarget
  positions: WeakMap<SessionTarget, Bookmark>
  mobile: boolean
  collapsed: boolean
  toggle: () => void
}

function ReaderPage({ feed, viewer, target, positions, mobile, collapsed, toggle }: ReaderPageProps) {
  const { sessions, connection } = useSessionFeedSnapshot(feed)
  const [removing, setRemoving] = useState<SessionTarget | null>(null)
  const selected = findSession(sessions, target)

  return <div className="session-reader" data-harness={target.harness} data-session-id={target.sessionId}>
    {!mobile && <header className="session-reader-toolbar">
      <NierButton aria-expanded={!collapsed} aria-controls="session-reader-sidebar" onClick={toggle}>
        {collapsed ? '展开侧栏' : '收起侧栏'}
      </NierButton>
      <div className="session-reader-heading">
        <h1>{selected?.displayName ?? target.displayName}</h1>
        <span>{target.harness}</span>
        <span className="session-reader-status" aria-live="polite">
          <SessionStatus connection={connection} session={selected} />
        </span>
        <code title={target.sessionId}>{target.sessionId}</code>
      </div>
    </header>}
    <div className="session-reader-body">
      {!mobile && !collapsed && <nav id="session-reader-sidebar" className="session-reader-sidebar" aria-label="会话列表">
        <header>
          <svg width="42" height="24" viewBox="0 0 60 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M0 16h9q21-18 42 0h9M9 16q21 18 42 0M14 10q16-13 32 0M14 22q16 13 32 0M30 0v4m0 24v4" />
            <path d="M30 8l6 8-6 8-6-8Z" /><path d="M30 12l3 4-3 4-3-4Z" fill="currentColor" stroke="none" />
          </svg>
          <h2>会话</h2>
        </header>
        {viewer.sessions.map(item => {
          const { harness, sessionId } = item
          const session = findSession(sessions, item)
          const name = session?.displayName ?? item.displayName
          return <div className="session-reader-item" key={JSON.stringify([harness, sessionId])}>
            <NierButton variant="quiet" data-session-id={sessionId} data-harness={harness}
              aria-current={item === target ? 'page' : undefined} onClick={() => viewer.select(item)}>
              <strong title={name}>{name}</strong>
              <code title={sessionId}><HostFlag host={harness} />{harness.toUpperCase()} · {sessionId.slice(0, 8)}</code>
              <span className="session-reader-status"><SessionStatus connection={connection} session={session} /></span>
            </NierButton>
            <NierButton variant="quiet" aria-label={`移出 ${name}`} title="从 viewer 移出" onClick={() => setRemoving(item)}>×</NierButton>
          </div>
        })}
      </nav>}
      <section className="session-reader-conversation" aria-label="所选对话">
        <Conversation key={viewer.id} positions={positions} feed={feed} target={target}
          mobile={mobile} viewer={viewer} remove={setRemoving} />
      </section>
    </div>
    {removing && viewer.sessions.includes(removing) && <ViewerRemoval target={removing}
      session={findSession(sessions, removing)} connection={connection} mobile={mobile}
      remove={viewer.remove} dismiss={() => setRemoving(null)} />}
  </div>
}

type ConversationProps = Omit<ReaderPageProps, 'collapsed' | 'toggle'> & {
  remove: (item: SessionTarget) => void
}

function useAnnotationCount(id: string | undefined, page: SessionConversation | undefined, notes: Annotations) {
  const [branch, setBranch] = useState<{ first: string; ids: Set<string> }>()
  const first = page?.hasMore ? page.messages[0]?.id : undefined
  const displayed = useMemo(() => new Set(page?.messages.map(message => message.id)), [page])
  const missing = useMemo(() => {
    if (!first || !notes.size) return
    const hidden = Array.from(notes.keys()).filter(key => !displayed.has(key))
    return hidden.length ? JSON.stringify(hidden) : undefined
  }, [first, notes, displayed])
  useLayoutEffect(() => {
    if (!missing || !first || !id) return
    const request = new AbortController()
    void fetchAnnotatedBranch(id, request.signal).then(result => {
      if (request.signal.aborted) return
      if (result.kind === 'ok') setBranch({ first, ids: new Set(result.value.messageIds) })
    })
    return () => request.abort()
  }, [id, missing, first, page])
  let count = 0
  for (const [messageId, answers] of notes) {
    if (displayed.has(messageId) || (first && branch?.first === first && branch.ids.has(messageId))) count += answers.size
  }
  return count
}

function Conversation({ positions, feed, target, mobile, viewer, remove }: ConversationProps) {
  const { draft, annotate, edit, quote, send, flush, focus } = viewer
  const [showDraft, setShowDraft] = useState(false)
  const [bookmark] = useState<Bookmark>(() => positions.get(target) ?? { limit: PAGE_SIZE })
  const [reading, setReading] = useState<Reading>({ kind: 'loading' })
  const [pictureRevision, setPictureRevision] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const summary = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (editing) focus({ messageId: editing.id, label: editing.questions[editing.index].label })
    return () => {
      focus(null)
      flush()
    }
  }, [editing, focus, flush])
  const reply = useRef<HTMLTextAreaElement>(null)
  const showReply = useCallback(() => {
    setEditing(null)
    if (mobile) setShowDraft(true)
  }, [mobile])
  const finish = useCallback(() => {
    flushSync(showReply)
    const button = summary.current
    const destination = button && !button.disabled ? button : reply.current
    destination?.focus({ preventScroll: true })
  }, [showReply])
  const quoteMessage = useCallback((text: string) => {
    flushSync(() => {
      if (mobile) showReply()
      quote(text)
    })
    reply.current?.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      const field = reply.current
      if (field && field === document.activeElement) field.setSelectionRange(field.value.length, field.value.length)
    })
  }, [mobile, quote, showReply])
  const pending = useRef<AbortController | null>(null)
  const snapshot = useSessionFeedSnapshot(feed)
  const selected = findSession(snapshot.sessions, target)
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
      setEditing(active => active && result.value.messages.some(message => message.id === active.id) ? active : null)
      bookmark.from = result.value.messages[0]?.id
      setReading({ kind: 'ready', page: result.value })
    } else {
      const message = result.kind === 'rejected' ? result.message : '无法读取对话，请检查连接后刷新。'
      setReading(previous => ({ kind: 'failed', message, page: previous.page?.messages.length ? previous.page : undefined }))
    }
  }, [target, bookmark])

  useEffect(() => {
    positions.set(target, bookmark)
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
      const last = findSession(before.sessions, target)
      const current = findSession(next.sessions, target)
      if (before.connection === 'live' && current?.cwd === last?.cwd && current?.online === last?.online && current?.state === last?.state &&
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
  }, [bookmark, feed, positions, read, target])

  const loadEarlier = useCallback(() => {
    bookmark.limit = Math.max(bookmark.limit, page?.messages.length ?? 0) * 2
    void read()
  }, [bookmark, page, read])

  const count = useAnnotationCount(viewer.id, page, draft.annotations)
  async function collect() {
    const collected = await viewer.collect()
    if (!collected || !reply.current) return
    flushSync(showReply)
    const field = reply.current
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
  }

  const working = snapshot.connection === 'live' && !!selected?.online && selected.state === 'working'
  const reason = snapshot.connection !== 'live' ? '状态连接已中断，仍可编辑草稿。'
    : !selected?.online ? '会话已离线，仍可编辑草稿。'
    : !selected.deliverable ? '此会话当前不可投递，仍可编辑草稿。'
    : reading.kind === 'failed' ? '未能核验对话，暂不能发送。'
    : !page ? '正在读取对话…' : null
  const canSend = !working && !reason && reading.kind === 'ready' && draft.receipt !== 'pending' && !!draft.text.trim()
  const offline = snapshot.connection === 'live' && !selected?.online
  const stale = snapshot.connection === 'interrupted' ? '连接中断' : offline ? '离线' : undefined
  const { tokens, contextWindow, provider, budget } = viewer.contextUsage ?? {}
  const contextMeter = useMemo(() => {
    const limit = budget ?? contextWindow
    const ratio = tokens !== undefined && limit !== undefined ? tokens / limit : 0
    const level = ratio >= 0.82 ? 'negative' : ratio >= 0.64 ? 'warning' : ratio >= 0.36 ? 'positive' : 'muted'
    const lastReport = stale && tokens !== undefined
    const caption = lastReport ? '上次上报' : '当前占用'
    return <div className="reader-context" data-level={level} data-stale={!!stale}>
      <ContextMeter tokens={tokens} contextWindow={limit} placeholder="--" hideLabel
        title={stale ? `上下文 · ${stale}` : '上下文'} caption={budget === undefined ? caption : `${caption} / 预算`}
        status={lastReport ? (mobile ? '上次上报' : `${stale} · 上次上报`) : mobile ? undefined : stale}>
        <dt>模型窗口</dt><dd>{exactTokens(contextWindow)}</dd>
        <dt>供应商</dt><dd>{provider ?? '未知'}</dd>
      </ContextMeter>
    </div>
  }, [tokens, contextWindow, provider, budget, stale, mobile])
  const earlier = useCallback(() => {
    if (pending.current || !page?.hasMore) return
    bookmark.limit = Math.max(bookmark.limit, page.messages.length) + PAGE_SIZE
    void read()
  }, [bookmark, page, read])
  function refresh() {
    setPictureRevision(value => value + 1)
    void read()
  }
  useReplyHeight(reply, draft.text, mobile)
  return <>
    {mobile ? <MobileReaderHeader viewer={viewer} feed={feed} target={target} remove={remove} contextMeter={contextMeter}
      refresh={refresh} failure={reading.kind === 'failed' ? reading.message : undefined}
      draftOpen={showDraft} openDraft={() => {
        flushSync(() => { setEditing(null); setShowDraft(!showDraft) })
        if (!showDraft) reply.current?.focus({ preventScroll: true })
      }} /> : <div className="session-reader-actions">
      {page?.hasMore && <NierButton disabled={reading.kind === 'loading'} onClick={earlier}>加载更早消息</NierButton>}
      <NierButton variant="quiet" onClick={refresh}>刷新</NierButton>
    </div>}
    {reading.kind === 'failed' && (!mobile || !page) && <div className="session-reader-error" role="alert">
      <span>{reading.message}</span>{page && <span>下方为上次读取的内容。</span>}
    </div>}
    {!mobile && viewer.status && <div className="session-reader-error" role="status">{viewer.status}</div>}
    <PictureRevision value={pictureRevision}>
      <Transcript page={page} bookmark={bookmark} loading={reading.kind === 'loading'} failed={reading.kind === 'failed'}
        onTop={mobile && reading.kind === 'ready' && page?.hasMore ? earlier : undefined} bottomRequest={mobile ? draft.sent : undefined}
        working={working} contextMeter={mobile ? null : contextMeter} quote={quoteMessage} loadEarlier={loadEarlier} annotations={draft.annotations} editing={editing}
        navigate={setEditing} annotate={annotate} finish={finish} />
    </PictureRevision>
    {mobile ? <MobileComposer reply={reply} summary={summary} focus={focus} flush={flush} status={viewer.status} text={draft.text} edit={edit} editing={editing}
      annotations={draft.annotations} annotate={annotate} navigate={setEditing} finish={finish}
      count={count} collect={collect} canSend={canSend} send={send} reason={reason} offline={offline}
      receipt={draft.receipt === 'rejected' ? '未提交。会话拒绝了回复，可重新发送。'
        : draft.receipt && (draft.receipt !== 'submitted' || draft.text) ? RECEIPTS[draft.receipt] : undefined}
      showDraft={showDraft} sent={draft.sent ?? 0} /> : <div className="session-reader-reply nier-form">
      <div className="session-reader-composer">
        <textarea ref={reply} aria-label="回复" rows={2} placeholder="输入回复，Enter 换行，Ctrl + Enter 发送"
          value={draft.text} onChange={event => edit(event.target.value)}
          onFocus={() => focus('draft')} onBlur={() => { focus(null); flush() }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || !event.ctrlKey || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            if (canSend && !event.repeat) void send()
          }} />
        <NierButton variant="quiet" ref={summary} disabled={!count} onClick={collect}><MessagesSquare size={16} aria-hidden="true" />汇总批注 ({count})</NierButton>
        <NierButton variant="primary" disabled={!canSend} aria-keyshortcuts="Control+Enter" onClick={send}>发送<ArrowUp size={16} aria-hidden="true" /></NierButton>
      </div>
      {reason && <p>{reason}</p>}
      {draft.receipt && <p role="status" data-receipt={draft.receipt}>{RECEIPTS[draft.receipt]}</p>}
    </div>}
  </>
}


