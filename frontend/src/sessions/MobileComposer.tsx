import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { ArrowUp, Maximize2 } from 'lucide-react'
import { NierButton } from '../app/NierButton'
import { answerShortcut, enterQuestion, type Annotations, type Editing, type QuestionActions } from './ReaderQuestion'
import { useMobileBack } from '../app/useMobileBack'
import { useReplyHeight } from './useReplyHeight'
import type { Viewer } from './useViewer'
import './mobile-composer.css'

type Props = QuestionActions & Pick<Viewer, 'focus' | 'flush' | 'status'> & {
  reply: RefObject<HTMLTextAreaElement | null>
  summary: RefObject<HTMLButtonElement | null>
  text: string
  edit: (text: string) => void
  editing: Editing | null
  annotations: Annotations
  count: number
  collect: () => void
  canSend: boolean
  send: () => void
  receipt?: string
  reason: string | null
  workingIndicator: ReactNode
  offline: boolean
  showDraft: boolean
  sent: number
}

export function MobileComposer({ reply, summary, focus, flush, status, text, edit, editing, annotations, annotate, navigate, finish,
  count, collect, canSend, send, receipt, reason, workingIndicator, offline, showDraft, sent }: Props) {
  const [fullscreen, setFullscreen] = useState(false)
  // Whitespace alone is not a saved annotation, but Enter must still insert a newline.
  const [blankAnswer, setBlankAnswer] = useState('')
  const lastSent = useRef(sent)
  const composing = useRef(false)
  const collapsed = offline && !showDraft && !editing
  const answers = editing ? annotations.get(editing.id) : undefined
  const question = editing?.questions[editing.index]
  const value = question ? answers?.get(question.label) ?? blankAnswer : text
  const last = editing && editing.index + 1 === editing.questions.length
  const notice = status ?? (editing ? null : receipt ?? (collapsed ? null : reason))

  useReplyHeight(reply, value)
  useMobileBack(!!editing, exit)
  useMobileBack(fullscreen, () => setFullscreen(false))

  useLayoutEffect(() => {
    if (!editing) {
      setBlankAnswer('')
      return
    }
    const input = reply.current!
    input.focus({ preventScroll: true })
    input.select()
  }, [editing, reply])

  useLayoutEffect(() => {
    const submitted = lastSent.current !== sent
    lastSent.current = sent
    if (collapsed || (submitted && !editing)) {
      reply.current!.blur()
      setFullscreen(false)
    }
  }, [collapsed, editing, reply, sent])

  function exit() {
    const input = reply.current!
    const trigger = input.closest('.session-reader-conversation')?.querySelector<HTMLButtonElement>(
      '.reader-question-title button[aria-expanded="true"]')
    input.blur()
    navigate(null)
    trigger?.focus({ preventScroll: true })
  }

  function complete() {
    setFullscreen(false)
    finish()
  }

  function move(delta: number) {
    if (!editing) return
    enterQuestion({ id: editing.id, answers, annotate, navigate, finish }, { ...editing, index: editing.index + delta })
  }

  function advance() {
    if (last) complete()
    else move(1)
  }

  function submit() {
    if (canSend && !composing.current) send()
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
    if (fullscreen && event.key === 'Escape') {
      event.preventDefault()
      setFullscreen(false)
    } else if (editing) {
      const action = answerShortcut(event, editing.index)
      if (action === 'next') advance()
      if (action === 'previous') move(-1)
      if (action === 'exit') exit()
    } else if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault()
      if (!event.repeat) submit()
    }
  }

  const sendButton = !editing && !collapsed && <NierButton variant={fullscreen ? 'quiet' : 'primary'}
    aria-label="发送" aria-keyshortcuts="Control+Enter" disabled={!canSend} onClick={submit}>
    {fullscreen ? '发送' : <ArrowUp size={21} aria-hidden="true" />}
  </NierButton>

  return <div className={`session-reader-reply mobile-composer nier-form${fullscreen ? ' is-fullscreen' : ''}`}
    hidden={collapsed && !count && !notice} onPointerDown={event => {
      // Keep the keyboard and selection while tapping editor controls, including a failed send.
      if (document.activeElement === reply.current && event.target instanceof Element && event.target.closest('button')) {
        event.preventDefault()
      }
    }}>
    {fullscreen && <div className="mobile-composer-heading">
      <NierButton variant="quiet" onClick={() => setFullscreen(false)}>收起</NierButton>
      <strong>{question?.label ?? '编辑回复'}</strong>
      {editing ? <NierButton variant="quiet" onClick={complete}>完成</NierButton> : sendButton}
    </div>}
    {!fullscreen && editing && <div className="mobile-composer-questions">
      <strong>{question!.label} · {editing.index + 1} / {editing.questions.length}</strong>
      <NierButton variant="quiet" disabled={!editing.index} onClick={() => move(-1)}>上一题</NierButton>
      <NierButton variant="quiet" onClick={advance}>{last ? '完成' : '下一题'}</NierButton>
      <NierButton variant="quiet" onClick={exit}>退出</NierButton>
    </div>}
    {notice && <p role="status" className="mobile-composer-status">{notice}</p>}
    {!editing && !fullscreen && count > 0 && <NierButton ref={summary} className="mobile-composer-summary"
      variant="quiet" onClick={collect}>汇总批注 ({count})</NierButton>}
    <div className="mobile-composer-field" hidden={collapsed}>
      {workingIndicator}
      <textarea ref={reply} rows={1} aria-label={question ? `${question.label} 批注内容` : '回复'}
        placeholder={question ? '留空跳过' : '输入回复…'} value={value}
        onFocus={() => focus(editing && question ? { messageId: editing.id, label: question.label } : 'draft')}
        onBlur={() => { focus(null); flush() }}
        onChange={event => {
          const next = event.target.value
          if (!editing) return edit(next)
          if (!next.trim()) setBlankAnswer(next)
          annotate(editing.id, question!.label, next, editing.order)
        }}
        onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
        onKeyDown={keyDown} />
      {!fullscreen && <NierButton variant="quiet" aria-label="全屏编辑" onClick={() => {
        reply.current!.focus({ preventScroll: true })
        setFullscreen(true)
      }}><Maximize2 size={17} aria-hidden="true" /></NierButton>}
    </div>
    {!fullscreen && sendButton}
  </div>
}
