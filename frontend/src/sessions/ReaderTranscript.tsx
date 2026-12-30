import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ConversationBody } from '../agents/ConversationBody'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { MessageActions, Outline, SelectionActions, type QuoteText } from './ReaderActions'
import { NierButton } from '../app/NierButton'
import type { SessionConversation, SessionMessage } from '../controllers/agentController'
import { MessageNotes, ReaderAnswer, ReaderProse, type Annotations, type Editing, type QuestionActions } from './ReaderQuestion'

export type Bookmark = {
  limit: number
  from?: string
  anchor?: { id: string; offset: number; scrollTop: number }
}

type TranscriptProps = QuestionActions & {
  page?: SessionConversation
  bookmark: Bookmark
  loading: boolean
  failed: boolean
  working: boolean
  quote: QuoteText
  loadEarlier: () => void
  annotations: Annotations
  editing: Editing | null
}

export const Transcript = memo(function Transcript({
  page, bookmark, loading, failed, working, quote, loadEarlier, annotations, editing, navigate, annotate, finish,
}: TranscriptProps) {
  const [seeking, setSeeking] = useState(false)
  const lastUser = useMemo(() => {
    if (page) {
      for (let i = page.messages.length - 1; i >= 0; i--) {
        if (page.messages[i].role === 'user') return i
      }
    }
    return -1
  }, [page])
  const jumpAfter = seeking && !loading ? lastUser : -1
  useLayoutEffect(() => {
    if (!seeking || loading) return
    if (!failed && lastUser < 0 && page?.hasMore) loadEarlier()
    else setSeeking(false)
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
    for (let i = last + 1; i < page.messages.length; i++) {
      content.current!.children[i].animate?.([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
        { duration: 180, easing: 'ease-out' })
    }
  }, [page])
  useLayoutEffect(() => {
    if (!page) return
    const { messages } = page
    const region = viewport.current!
    const list = content.current!
    const rows = list.children
    let followedTop: number | undefined
    function remember() {
      // A queued scroll from following the bottom can arrive after the keyboard
      // or a growing draft shrinks the region, before ResizeObserver runs again.
      if (region.scrollTop === followedTop) return
      followedTop = undefined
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
      if (region.querySelector('.reader-question-editor:focus-within')) {
        remember()
        return
      }
      const anchor = bookmark.anchor
      if (!anchor) {
        region.scrollTop = region.scrollHeight
        followedTop = region.scrollTop
        return
      }
      const row = rows[messages.findIndex(message => message.id === anchor.id)]
      if (row) region.scrollTop += row.getBoundingClientRect().top - region.getBoundingClientRect().top - anchor.offset
      else {
        region.scrollTop = anchor.scrollTop
        remember()
      }
    }
    if (jumpAfter >= 0) {
      const answer = rows[jumpAfter + 1]
      // Let the browser clamp short rounds to the bottom and resume following new messages.
      if (answer) region.scrollTop += answer.getBoundingClientRect().top - region.getBoundingClientRect().top
      else region.scrollTop = region.scrollHeight
      remember()
    } else restore()
    region.addEventListener('scroll', remember)
    const observer = new ResizeObserver(restore)
    observer.observe(region)
    observer.observe(list)
    return () => { region.removeEventListener('scroll', remember); observer.disconnect() }
  }, [bookmark, page, jumpAfter])

  return <>
    <div className="session-reader-messages" tabIndex={0} role="region" aria-label="对话正文" aria-busy={loading} ref={viewport}>
      <div className="session-reader-list" ref={content}>
        {page?.messages.map(message => <Message key={message.id} quote={quote} {...message} cwd={page.cwd}
          answers={annotations.get(message.id)} editing={editing?.id === message.id ? editing : undefined}
          navigate={navigate} annotate={annotate} finish={finish} />)}
      </div>
      {page?.messages.length === 0 && <p className="console-transcript-empty">暂无对话消息。</p>}
      {!page && loading && <p className="console-transcript-empty">正在读取对话…</p>}
    </div>
    <SelectionActions viewport={viewport} quote={quote} />
    <div className="session-reader-navigation">
      {working && <span className="session-reader-working" role="status" aria-label="会话工作中">
        <span /><span /><span />
        <span /><span /><span />
        <span /><span /><span />
      </span>}
      <NierButton variant="quiet" onClick={() => setSeeking(true)} disabled={loading || (lastUser < 0 && !page?.hasMore)}>
        <ChevronUp size={15} aria-hidden="true" />回到上次用户回复
      </NierButton>
      <NierButton variant="quiet" onClick={() => { viewport.current!.scrollTop = viewport.current!.scrollHeight }}>
        回到底部<ChevronDown size={15} aria-hidden="true" />
      </NierButton>
    </div>
  </>
})

type MessageProps = SessionMessage & MessageNotes & { cwd: string; quote: QuoteText }

const Message = memo(function Message({ answers, editing, navigate, annotate, finish, quote, ...message }: MessageProps) {
  const [raw, setRaw] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const { id, role, timestamp } = message
  const ends = useMemo(() => {
    if (!answers) return
    const result = new Map<number, number>()
    for (const [offset, answer] of answers) result.set(answer.end, offset)
    return result
  }, [answers])
  const date = timestamp == null ? null : new Date(timestamp)
  const label = role === 'user' ? '用户' : '助手'
  return <article className="console-message" data-role={role} data-message-id={id} aria-label={label}>
    <header>
      <strong>{label}</strong>
      {date && Number.isFinite(date.getTime()) && <time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN')}</time>}
    </header>
    {!raw && role === 'assistant' && <Outline body={body} text={message.text} />}
    <div className="reader-body" ref={body}>
      <MessageNotes value={{ id, answers, ends, editing, navigate, annotate, finish }}>
        <ConversationBody {...message} prose={ReaderProse} raw={raw} />
        {!raw && role === 'assistant' && <ReaderAnswer />}
      </MessageNotes>
    </div>
    {message.text && <MessageActions text={message.text} raw={raw} quote={quote} toggle={() => {
      if (editing) navigate(null)
      setRaw(!raw)
    }} />}
  </article>
})
