import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ProseRenderer } from '../agents/ConsoleMarkdown'
import { NierButton } from '../app/NierButton'

type Question = { label: string; offset: number }
type Answers = ReadonlyMap<number, { label: string; text: string }>
export type Annotations = ReadonlyMap<string, Answers>
export type Editing = { id: string; questions: Question[]; index: number }
export type QuestionActions = {
  annotate: (id: string, question: Question, text: string) => void
  navigate: (editing: Editing | null) => void
  finish: () => void
}

export type MessageNotes = QuestionActions & { id: string; answers?: Answers; editing?: Editing }
export const MessageNotes = createContext<MessageNotes | null>(null)

// Match a question heading, not a reference such as “Q1–Q8 已确认” in ordinary prose.
const marker = /^(?:#{1,6}\s+)?(?:❓\uFE0F?\s*)?(?:\*\*|__)?(Q\d+)(?:\*\*|__)?(?=\s*[:：?？]|\s+[-–—]\s+)/

export const ReaderProse: ProseRenderer = ({ source, offset, children }) => {
  const label = marker.exec(source)?.[1]
  if (!label) return children
  return <ReaderQuestion label={label} offset={offset}>{children}</ReaderQuestion>
}

function ReaderQuestion({ label, offset, children }: Question & { children: ReactNode }) {
  const { id, answers, editing, annotate, navigate, finish } = useContext(MessageNotes)!
  const saved = answers?.get(offset)
  const active = editing?.questions[editing.index].offset === offset
  const field = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    if (!active) return
    const input = field.current!
    input.focus({ preventScroll: true })
    input.select()
    const row = input.closest<HTMLElement>('.reader-question')!
    row.scrollIntoView?.({ block: 'start' })
    input.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  function enter(questions: Question[], index: number) {
    const question = questions[index]
    if (!answers?.has(question.offset)) annotate(id, question, '是')
    navigate({ id, questions, index })
  }

  function advance() {
    if (!editing) return
    if (editing.index + 1 === editing.questions.length) finish()
    else enter(editing.questions, editing.index + 1)
  }

  return <div className="reader-question" data-question={label} data-offset={offset}>
    <div className="reader-question-title">
      {children}
      <NierButton ref={trigger} variant="quiet" aria-label={`${label} ${saved ? '已批注' : '批注'}`}
        aria-expanded={active} onClick={event => {
          if (active) {
            field.current!.focus()
            field.current!.select()
            return
          }
          // A native image can split one answer across several Markdown trees.
          const article = event.currentTarget.closest('article')!
          const questions = Array.from(article.querySelectorAll<HTMLElement>('[data-question]'), row =>
            ({ label: row.dataset.question!, offset: Number(row.dataset.offset) }))
          enter(questions, questions.findIndex(question => question.offset === offset))
        }}>
        {active ? '批注中' : saved ? '已批注' : '批注'}
      </NierButton>
    </div>
    {active ? <div className="reader-question-editor nier-form" onBlur={event => {
      const next = event.relatedTarget
      if (next instanceof Element && (event.currentTarget.contains(next) || next.closest('.reader-question-title button'))) return
      navigate(null)
    }}>
      <strong>{label}</strong>
      <textarea ref={field} rows={1} aria-label={`${label} 批注内容`} defaultValue={saved?.text}
        placeholder="留空跳过" onChange={event => annotate(id, { label, offset }, event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return
          if (event.key === 'Tab') {
            event.preventDefault()
            if (!event.repeat) advance()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            navigate(null)
            trigger.current!.focus({ preventScroll: true })
          } else if (event.key === 'ArrowUp' && editing.index > 0 &&
            !event.currentTarget.value.slice(0, event.currentTarget.selectionStart).includes('\n')) {
            event.preventDefault()
            enter(editing.questions, editing.index - 1)
          }
        }} />
      <NierButton onClick={advance}>{editing.index + 1 === editing.questions.length ? '完成' : '下一题'}</NierButton>
    </div> : saved && <div className="reader-question-answer"><strong>{label}</strong> <span>{saved.text}</span></div>}
  </div>
}
