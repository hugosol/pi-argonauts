import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, Menu, MessagesSquare } from 'lucide-react'
import { useReplyHeight } from './useReplyHeight'
import { MobileComposer } from './MobileComposer'
import { MobileReaderHeader } from './MobileReaderHeader'
import { PictureRevision } from '../agents/LocalPicture'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import {
  fetchSessionConversation, replyToSession,
  type ResendStatus, type SessionConversation, type SessionTarget,
} from '../controllers/agentController'
import type { ConnectionStatus, SessionFeed, SessionView } from './sessionFeed'
import { findSession, type Viewer } from './useViewer'
import { STATE_LABELS } from './SessionsPanel'
import { useSessionFeedSnapshot } from './useSessionFeed'
import { Transcript, type Bookmark } from './ReaderTranscript'
import type { Annotations, Editing, QuestionActions } from './ReaderQuestion'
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

type Draft = { text: string; revision: number; sent?: number; receipt?: ResendStatus | 'pending'; annotations: Annotations }
const EMPTY_DRAFT: Draft = { text: '', revision: 0, annotations: new Map() }

type Reading =
  | { kind: 'loading'; page?: SessionConversation }
  | { kind: 'ready'; page: SessionConversation }
  | { kind: 'failed'; page?: SessionConversation; message: string }

type ReaderProps = { feed: SessionFeed; viewer: Viewer; active: boolean; openMenu: () => void }

function SessionStatus({ connection, session }: { connection: ConnectionStatus; session?: SessionView }) {
  if (connection !== 'live') return <span>状态未知</span>
  if (!session?.online) return <span>未接入</span>
  return <>
    <span className="session-reader-connected">已接入</span>
    <span data-state={session.state}>{session.state ? STATE_LABELS[session.state] : '状态同步中…'}</span>
  </>
}

export function SessionReader({ feed, viewer, active, openMenu }: ReaderProps) {
  const mobile = useIsMobile()
  const [positions] = useState(() => new Map<SessionTarget, Bookmark>())
  const [drafts, setDrafts] = useState(() => new Map<SessionTarget, Draft>())
  const [collapsed, setCollapsed] = useState(false)
  const annotate = useCallback<QuestionActions['annotate']>((id, question, text) => {
    const target = viewer.selected!
    setDrafts(current => {
      const draft = current.get(target) ?? EMPTY_DRAFT
      const answers = new Map(draft.annotations.get(id))
      if (text.trim()) answers.set(question.offset, { ...question, text })
      else answers.delete(question.offset)
      const annotations = new Map(draft.annotations)
      if (answers.size) annotations.set(id, answers)
      else annotations.delete(id)
      return new Map(current).set(target, { ...draft, annotations })
    })
  }, [viewer.selected])
  const quote = useCallback((value: string) => {
    const target = viewer.selected!
    const citation = value.replace(/\r\n?/g, '\n').replace(/^/gm, '> ') + '\n\n'
    setDrafts(current => {
      const draft = current.get(target) ?? EMPTY_DRAFT
      const separator = draft.text && !draft.text.endsWith('\n') ? '\n' : ''
      return new Map(current).set(target, {
        ...draft, text: draft.text + separator + citation, revision: draft.revision + 1,
        receipt: draft.receipt === 'pending' ? 'pending' : undefined,
      })
    })
  }, [viewer.selected])
  if (!active) return null
  if (!viewer.selected) return <>
    {mobile && <NierButton variant="quiet" aria-label="展开导航" aria-controls="main-navigation" onClick={openMenu}>
      <Menu size={20} aria-hidden="true" /> viewer
    </NierButton>}
    <div className="nier-sheet nier-empty">
    <strong>viewer 暂无会话</strong>
    <p>从 Agent 的当前会话或历史中点击 view，打开要阅读的会话。</p>
    </div>
  </>
  const target = viewer.selected
  const draft = drafts.get(target) ?? EMPTY_DRAFT

  function remove(item: SessionTarget) {
    const saved = drafts.get(item)
    if ((saved?.text || saved?.annotations.size) && !window.confirm('移出此会话并丢弃未发送的草稿和批注？')) return
    positions.delete(item)
    if (drafts.has(item)) setDrafts(current => {
      const next = new Map(current)
      next.delete(item)
      return next
    })
    viewer.remove(item)
  }

  function edit(text: string, annotations = draft.annotations) {
    setDrafts(current => new Map(current).set(target, {
      ...draft, text, annotations, revision: draft.revision + 1, receipt: draft.receipt === 'pending' ? 'pending' : undefined,
    }))
  }

  async function send() {
    setDrafts(current => new Map(current).set(target, { ...draft, receipt: 'pending' }))
    const receipt = await replyToSession(target, draft.text)
    setDrafts(current => {
      // A removed and reopened session owns a different draft, even with the same native ID.
      const latest = current.get(target)
      if (!latest) return current
      const clear = receipt === 'submitted' && latest.revision === draft.revision
      return new Map(current).set(target, { ...latest, receipt, text: clear ? '' : latest.text, sent: clear ? draft.revision : latest.sent })
    })
  }

  return <ReaderPage feed={feed} target={target} viewer={viewer} remove={remove}
    mobile={mobile} collapsed={collapsed} toggle={() => setCollapsed(!collapsed)}>
    <Conversation key={JSON.stringify([target.harness, target.sessionId])} positions={positions} feed={feed} target={target}
      mobile={mobile} viewer={viewer} remove={remove} openMenu={openMenu}
      draft={draft} quote={quote} annotate={annotate} edit={edit} send={send} />
  </ReaderPage>
}

type ReaderPageProps = {
  feed: SessionFeed
  viewer: Viewer
  target: SessionTarget
  remove: (item: SessionTarget) => void
  mobile: boolean
  collapsed: boolean
  toggle: () => void
  children: React.ReactNode
}

function ReaderPage({ feed, viewer, target, remove, mobile, collapsed, toggle, children }: ReaderPageProps) {
  const { sessions, connection } = useSessionFeedSnapshot(feed)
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
        <header><h2>会话</h2></header>
        {viewer.sessions.map(item => {
          const { harness, sessionId } = item
          const session = findSession(sessions, item)
          const name = session?.displayName ?? item.displayName
          return <div className="session-reader-item" key={JSON.stringify([harness, sessionId])}>
            <NierButton variant="quiet" data-session-id={sessionId} data-harness={harness}
              aria-current={item === target ? 'page' : undefined} onClick={() => {
                if (item !== target) viewer.open(item)
              }}>
              <strong title={name}>{name}</strong>
              <code title={sessionId}>{harness.toUpperCase()} · {sessionId.slice(0, 8)}</code>
              <span className="session-reader-status"><SessionStatus connection={connection} session={session} /></span>
            </NierButton>
            <NierButton variant="quiet" aria-label={`移出 ${name}`} title="从 viewer 移出" onClick={() => remove(item)}>×</NierButton>
          </div>
        })}
      </nav>}
      <section className="session-reader-conversation" aria-label="所选对话">{children}</section>
    </div>
  </div>
}

type ConversationProps = Pick<ReaderPageProps, 'feed' | 'viewer' | 'target' | 'remove' | 'mobile'> & {
  positions: Map<SessionTarget, Bookmark>
  openMenu: () => void
  draft: Draft
  annotate: QuestionActions['annotate']
  quote: (value: string) => void
  edit: (text: string, annotations?: Annotations) => void
  send: () => void
}

function Conversation({ positions, feed, target, draft, annotate, quote, edit, send, mobile, viewer, remove, openMenu }: ConversationProps) {
  const [showDraft, setShowDraft] = useState(false)
  const [bookmark] = useState<Bookmark>(() => positions.get(target) ?? { limit: PAGE_SIZE })
  const [reading, setReading] = useState<Reading>({ kind: 'loading' })
  const [pictureRevision, setPictureRevision] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const summary = useRef<HTMLButtonElement>(null)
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

  useLayoutEffect(() => {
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

  // Only answers on the displayed branch participate. Keep notes on other branches intact.
  const annotated = useMemo(() => draft.annotations.size && page
    ? page.messages.filter(message => message.role === 'assistant' && draft.annotations.has(message.id))
    : [], [draft.annotations, page])
  const count = annotated.reduce((total, message) => total + draft.annotations.get(message.id)!.size, 0)
  function collect() {
    const remaining = new Map(draft.annotations)
    let text = draft.text
    if (text && !text.endsWith('\n')) text += '\n'
    for (const { id } of annotated) {
      const answers = remaining.get(id)!
      for (const [, answer] of [...answers].sort(([a], [b]) => a - b)) {
        text += answer.label + ' ' + answer.text + '\n'
      }
      remaining.delete(id)
    }
    flushSync(() => {
      showReply()
      edit(text, remaining)
    })
    reply.current?.focus({ preventScroll: true })
    reply.current?.setSelectionRange(text.length, text.length)
  }

  const working = snapshot.connection === 'live' && !!selected?.online && selected.state === 'working'
  const reason = snapshot.connection !== 'live' ? '状态连接已中断，仍可编辑草稿。'
    : !selected?.online ? '会话已离线，仍可编辑草稿。'
    : !selected.deliverable ? '此会话当前不可投递，仍可编辑草稿。'
    : reading.kind === 'failed' ? '未能核验对话，暂不能发送。'
    : !page ? '正在读取对话…' : null
  const canSend = !working && !reason && reading.kind === 'ready' && draft.receipt !== 'pending' && !!draft.text.trim()
  const offline = snapshot.connection === 'live' && !selected?.online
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
    {mobile ? <MobileReaderHeader viewer={viewer} feed={feed} target={target} remove={remove} openMenu={openMenu}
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
    <PictureRevision value={pictureRevision}>
      <Transcript page={page} bookmark={bookmark} loading={reading.kind === 'loading'} failed={reading.kind === 'failed'}
        onTop={mobile && reading.kind === 'ready' && page?.hasMore ? earlier : undefined} bottomRequest={mobile ? draft.sent : undefined}
        working={working} quote={quoteMessage} loadEarlier={loadEarlier} annotations={draft.annotations} editing={editing}
        navigate={setEditing} annotate={annotate} finish={finish} />
    </PictureRevision>
    {mobile ? <MobileComposer reply={reply} summary={summary} text={draft.text} edit={edit} editing={editing}
      annotations={draft.annotations} annotate={annotate} navigate={setEditing} finish={finish}
      count={count} collect={collect} canSend={canSend} send={send} reason={reason} offline={offline}
      receipt={draft.receipt === 'rejected' ? '未提交。会话拒绝了回复，可重新发送。'
        : draft.receipt && (draft.receipt !== 'submitted' || draft.text) ? RECEIPTS[draft.receipt] : undefined}
      showDraft={showDraft} sent={draft.sent ?? 0} /> : <div className="session-reader-reply nier-form">
      <div className="session-reader-composer">
        <textarea ref={reply} aria-label="回复" rows={2} placeholder="输入回复，Enter 换行，Ctrl + Enter 发送"
          value={draft.text} onChange={event => edit(event.target.value)}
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


