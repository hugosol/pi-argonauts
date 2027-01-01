import { Fragment, memo, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ArrowDownToLine } from 'lucide-react'
import { ConversationBody } from '../agents/ConversationBody'
import { CodeExpansion } from '../agents/ReaderCode'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import type { CompactMarker, ConversationView, SessionConversation, SessionMessage } from '../controllers/agentController'
import { ReaderCompact } from './ReaderCompact'
import { MessageActions, Outline, SelectionActions, type QuoteText } from './ReaderActions'
import { MessageNotes, ReaderAnswer, ReaderProse, useQuestionEnds, type Annotations, type Editing, type QuestionActions } from './ReaderQuestion'
import './reader-transcript.css'

const LATEST_REPLY = '最近用户回复'

function ReplyJumpIcon({ size }: { size: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
    <path d="M11 17H7l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2M7 8h6M7 12h3M18 21V11l-4 4m4-4 4 4" />
  </svg>
}

type Expansion = { blocks: Map<string, boolean>; outlines: Set<string> }

export type Bookmark = {
  limit: number
  from?: string
  anchor?: { id: string; offset: number }
  expansion?: Expansion
  latest?: string | null
  unread?: boolean
}

type TranscriptProps = QuestionActions & {
  page?: SessionConversation
  changeView: (view: ConversationView) => void
  loadFrom: (id: string) => void
  bookmark: Bookmark
  loading: boolean
  failed: boolean
  workingIndicator: ReactNode
  contextMeter: ReactNode
  quote: QuoteText
  loadEarlier: () => void
  onTop?: () => void
  bottomRequest?: number
  annotations: Annotations
  editing: Editing | null
}

// A pan never produces a click. Don't intercept touchstart, native text selection or controls.
function dismissKeyboard(event: MouseEvent<HTMLDivElement>) {
  const field = document.activeElement
  if (!(field instanceof HTMLTextAreaElement) || !field.closest('.session-reader-reply')) return
  if ((event.target as Element).closest('button, a, input, textarea, summary') || window.getSelection()?.isCollapsed === false) return
  field.blur()
}

export const Transcript = memo(function Transcript({
  page, bookmark, loading, failed, workingIndicator, contextMeter, quote, loadEarlier, loadFrom, changeView, onTop, bottomRequest,
  annotations, editing, navigate, annotate, finish,
}: TranscriptProps) {
  const mobile = useIsMobile()
  const expansion = useMemo(() => mobile ? bookmark.expansion ?? {
    blocks: new Map<string, boolean>(), outlines: new Set<string>(),
  } : undefined, [bookmark, mobile])
  useLayoutEffect(() => { if (expansion) bookmark.expansion = expansion }, [bookmark, expansion])

  const compact = page?.compact
  const markers = useMemo(() => {
    if (!compact?.markers?.length) return
    const groups = new Map<string | undefined, CompactMarker[]>()
    for (const marker of compact.markers) {
      const group = groups.get(marker.beforeMessageId)
      if (group) group.push(marker)
      else groups.set(marker.beforeMessageId, [marker])
    }
    return groups
  }, [compact])
  const [seeking, setSeeking] = useState<'turn' | 'kept' | null>(null)
  const [jumps, setJumps] = useState<'none' | 'turn' | 'away' | 'unread'>('none')
  const lastUser = useMemo(() => {
    if (page) {
      for (let i = page.messages.length - 1; i >= 0; i--) {
        if (page.messages[i].role === 'user') return i
      }
    }
    return -1
  }, [page])
  const jumpTo = !seeking || loading || failed || !page ? -1 : seeking === 'kept'
    ? page.messages.findIndex(message => message.id === compact?.firstKeptMessageId)
    : lastUser < 0 ? -1 : lastUser + 1
  useLayoutEffect(() => {
    if (!seeking || loading) return
    if (!failed && seeking === 'turn' && lastUser < 0 && page?.hasMore) loadEarlier()
    else setSeeking(null)
  }, [seeking, loading, failed, lastUser, page, loadEarlier])

  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const previousLast = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const previous = previousLast.current
    previousLast.current = page?.messages.at(-1)?.id
    if (!page || !previous || previous === previousLast.current) return
    const last = page.messages.findIndex(message => message.id === previous)
    if (last < 0 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const rows = content.current!.getElementsByClassName('console-message')
    for (let i = last + 1; i < page.messages.length; i++) {
      rows[i].animate?.([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
        { duration: 180, easing: 'ease-out' })
    }
  }, [page])

  const requestEarlier = useEffectEvent(() => {
    if (!loading && !failed && !seeking) onTop?.()
  })
  const sent = useRef(bottomRequest)
  const question = mobile ? editing : null
  const alignQuestion = useRef(false)
  useLayoutEffect(() => {
    if (!question) return
    const list = content.current!
    alignQuestion.current = true
    return () => {
      alignQuestion.current = false
      list.style.removeProperty('padding-bottom')
    }
  }, [question])

  useLayoutEffect(() => {
    if (!page) return
    const { messages, hasMore } = page
    const region = viewport.current!
    const list = content.current!
    const rows = list.getElementsByClassName('console-message')
    const title = question && list.querySelector('.reader-question-title button[aria-expanded=true]')?.parentElement
    const wasSent = sent.current !== bottomRequest
    sent.current = bottomRequest
    const latest = messages.at(-1)?.id ?? null
    const appended = mobile && bookmark.latest !== undefined && bookmark.latest !== latest &&
      (bookmark.latest === null || messages.some(message => message.id === bookmark.latest))
    bookmark.latest = latest
    const composing = mobile && (question || region.parentElement!.querySelector('.session-reader-reply:focus-within, .session-reader-reply.is-fullscreen'))
    if (appended && (bookmark.anchor || composing)) bookmark.unread = true

    let lastTop = region.scrollTop
    let requested = false
    function updateJumps() {
      if (!mobile) return
      const distance = region.scrollHeight - region.clientHeight
      const gap = distance - region.scrollTop
      if (gap <= 4) bookmark.unread = false
      setJumps(bookmark.unread ? 'unread' : gap > 48 ? 'away' : distance > 4 || hasMore ? 'turn' : 'none')
    }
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
      bookmark.anchor = { id: messages[low].id, offset: rows[low].getBoundingClientRect().top - top }
    }
    function interrupt() { alignQuestion.current = false }
    function scrolled() {
      // Ignore queued events from our own positioning, including after a keyboard resize.
      const top = region.scrollTop
      if (top === lastTop) return
      const reachedTop = top <= 16 && lastTop > top && lastTop > 0
      lastTop = top
      interrupt()
      remember()
      updateJumps()
      if (mobile && reachedTop && !requested && hasMore) {
        requested = true
        requestEarlier()
      }
    }
    function restore() {
      if (title && region.clientHeight) {
        // A short last question still needs room to reach the top before the keyboard opens.
        const space = Math.ceil(region.clientHeight - list.lastElementChild!.getBoundingClientRect().bottom + title.getBoundingClientRect().top)
        list.style.paddingBottom = space > 0 ? `${space}px` : ''
      }
      const anchor = bookmark.anchor
      if (title && alignQuestion.current) {
        const delta = title.getBoundingClientRect().top - region.getBoundingClientRect().top
        if (Math.abs(delta) > 1) region.scrollTop += delta
        remember()
      } else if (!mobile && region.querySelector('.reader-question-editor:focus-within')) remember()
      else if (!anchor) region.scrollTop = region.scrollHeight
      else {
        const row = rows[messages.findIndex(message => message.id === anchor.id)]
        if (row) region.scrollTop += row.getBoundingClientRect().top - region.getBoundingClientRect().top - anchor.offset
        else {
          region.scrollTop = region.scrollHeight
          remember()
        }
      }
      lastTop = region.scrollTop
      updateJumps()
    }
    if (mobile && wasSent) bookmark.anchor = undefined
    else if (jumpTo >= 0 && !composing) {
      const answer = rows[jumpTo]
      // Let the browser clamp short rounds to the bottom and resume following new messages.
      if (answer) region.scrollTop += answer.getBoundingClientRect().top - region.getBoundingClientRect().top
      else region.scrollTop = region.scrollHeight
      remember()
    } else if (appended && composing && !bookmark.anchor) remember()
    restore()
    region.addEventListener('scroll', scrolled)
    if (title) {
      region.addEventListener('pointerdown', interrupt, { passive: true })
      region.addEventListener('touchstart', interrupt, { passive: true })
      region.addEventListener('wheel', interrupt, { passive: true })
    }
    const observer = new ResizeObserver(restore)
    observer.observe(region)
    observer.observe(list)
    return () => {
      region.removeEventListener('scroll', scrolled)
      region.removeEventListener('pointerdown', interrupt)
      region.removeEventListener('touchstart', interrupt)
      region.removeEventListener('wheel', interrupt)
      observer.disconnect()
    }
  }, [bookmark, page, jumpTo, mobile, question, bottomRequest])

  const canSeek = lastUser >= 0 || page?.hasMore
  function bottom() { viewport.current!.scrollTop = viewport.current!.scrollHeight }
  function locate() {
    const start = compact?.firstKeptMessageId
    if (!start) return
    setSeeking('kept')
    if (!page?.messages.some(message => message.id === start)) loadFrom(start)
  }
  function markersBefore(id?: string) {
    return markers?.get(id)?.map(marker => <div key={marker.id} className="reader-compact-marker" data-compact-id={marker.id}>
      上下文压缩{marker.timestamp && <time dateTime={marker.timestamp}>{new Date(marker.timestamp).toLocaleString('zh-CN')}</time>}
    </div>)
  }
  return <>
    {compact && <ReaderCompact compact={compact} loading={loading} changeView={changeView} locate={locate} />}
    <div className="session-reader-messages" tabIndex={0} role="region" aria-label="对话正文" aria-busy={loading}
      ref={viewport} onClick={mobile ? dismissKeyboard : undefined}>
      <div className="session-reader-list" ref={content} data-turn={mobile && canSeek && jumps !== 'none' ? '' : undefined}>
        {page?.messages.map(message => <Fragment key={message.id}>
          {markersBefore(message.id)}
          <Message quote={quote} {...message} cwd={page.cwd} expansion={expansion}
            kept={compact && !compact.current && !compact.fallback ? message.kept : undefined}
            keptStart={message.id === compact?.firstKeptMessageId}
            answers={annotations.get(message.id)} editing={editing?.id === message.id ? editing : undefined}
            navigate={navigate} annotate={annotate} finish={finish} />
        </Fragment>)}
        {markersBefore()}
      </div>
      {page?.messages.length === 0 && <p className="console-transcript-empty">暂无对话消息。</p>}
      {!page && loading && <p className="console-transcript-empty">正在读取对话…</p>}
    </div>
    <SelectionActions viewport={viewport} quote={quote} />
    {mobile ? !editing && jumps !== 'none' && <div className="reader-jump-slot">
      <div className="reader-jumps">
        {canSeek && <NierButton className="reader-turn" aria-label={LATEST_REPLY} title={LATEST_REPLY} disabled={loading} onClick={() => setSeeking('turn')}>
          <ReplyJumpIcon size={20} />
        </NierButton>}
        {jumps !== 'turn' && <NierButton onClick={bottom} aria-label={jumps === 'unread' ? '有新消息，回到底部' : '回到底部'}>
          {jumps === 'unread' && <span role="status">新消息</span>}<ArrowDownToLine size={20} aria-hidden="true" />
        </NierButton>}
      </div>
    </div> : <div className="session-reader-navigation">
      {workingIndicator}
      {contextMeter}
      <NierButton className="reader-turn" aria-label={LATEST_REPLY} title={LATEST_REPLY} onClick={() => setSeeking('turn')} disabled={loading || !canSeek}>
        <ReplyJumpIcon size={17} /><span>{LATEST_REPLY}</span>
      </NierButton>
      <NierButton aria-label="回到底部" title="回到底部" onClick={bottom}>
        <span>回到底部</span><ArrowDownToLine size={17} aria-hidden="true" />
      </NierButton>
    </div>}
  </>
})

type MessageProps = SessionMessage & MessageNotes & { cwd: string; quote: QuoteText; expansion?: Expansion; keptStart: boolean }

const Message = memo(function Message({ answers, editing, navigate, annotate, finish, quote, expansion, kept, keptStart, ...message }: MessageProps) {
  const [raw, setRaw] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const { id, role, timestamp } = message
  const code = useMemo(() => expansion ? { id, blocks: expansion.blocks } : null, [id, expansion])
  const ends = useQuestionEnds(body, !raw && !!answers)
  const date = timestamp == null ? null : new Date(timestamp)
  const label = role === 'user' ? '用户' : '助手'
  const actions = message.text && <MessageActions mobile={!!expansion} text={message.text} raw={raw} quote={quote} toggle={() => {
    if (editing) navigate(null)
    setRaw(!raw)
  }} />
  return <article className="console-message" data-role={role} data-message-id={id} aria-label={label}
    data-kept={kept} data-kept-start={keptStart ? kept : undefined}>
    <header>
      <strong>{label}</strong>
      {date && Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN')}</time>}
      {expansion && actions}
    </header>
    {!raw && role === 'assistant' && <Outline body={body} text={message.text} id={id} expanded={expansion?.outlines} />}
    <div className="reader-body" ref={body}>
      <MessageNotes value={{ id, answers, ends, editing, navigate, annotate, finish }}>
        <CodeExpansion value={code}>
          <ConversationBody {...message} prose={ReaderProse} raw={raw} />
        </CodeExpansion>
        {!raw && role === 'assistant' && <ReaderAnswer />}
      </MessageNotes>
    </div>
    {!expansion && actions}
  </article>
})
