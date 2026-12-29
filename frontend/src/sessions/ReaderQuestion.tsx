import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { ProseRenderer } from '../agents/ConsoleMarkdown'
import { NierButton } from '../app/NierButton'
import { positionAnswer } from './positionAnswer'

type Question = { label: string; offset: number; end: number }
type Answers = ReadonlyMap<number, Question & { text: string }>
export type Annotations = ReadonlyMap<string, Answers>
export type Editing = { id: string; questions: Question[]; index: number }
export type QuestionActions = {
  annotate: (id: string, question: Question, text: string) => void
  navigate: (editing: Editing | null) => void
  finish: () => void
}

export type MessageNotes = QuestionActions & { id: string; answers?: Answers; editing?: Editing }
export const MessageNotes = createContext<(MessageNotes & { ends?: Map<number, number> }) | null>(null)

// Match a question heading, not a reference such as “Q1–Q8 已确认” in ordinary prose.
const marker = /^(?:#{1,6}\s+)?(?:❓\uFE0F?\s*)?(?:\*\*|__)?(Q\d+)(?:\*\*|__)?(?=\s*[:：?？]|\s+[-–—]\s+)/

// Use rendered Markdown boundaries: native images can split a single question across trees.
function questionsIn(article: HTMLElement) {
  const boundaries = article.querySelectorAll<HTMLElement>('[data-question], hr[data-offset]')
  const questions: Question[] = []
  boundaries.forEach((row, index) => {
    const { question: label, offset } = row.dataset
    if (label) questions.push({ label, offset: Number(offset), end: Number(boundaries[index + 1]?.dataset.offset ?? Infinity) })
  })
  return questions
}

function enter(notes: MessageNotes, questions: Question[], index: number) {
  const question = questions[index]
  if (!notes.answers?.has(question.offset)) notes.annotate(notes.id, question, '是')
  notes.navigate({ id: notes.id, questions, index })
}

export const ReaderProse: ProseRenderer = ({ source, offset, separator, children }) => {
  if (separator) return <><ReaderAnswer end={offset} />{children}</>
  const label = marker.exec(source)?.[1]
  if (!label) return children
  return <>
    <ReaderAnswer end={offset} />
    <div className="reader-question-title" data-question={label} data-offset={offset}>
      {children}
      <QuestionButton label={label} offset={offset} />
    </div>
  </>
}

function QuestionButton({ label, offset }: Pick<Question, 'label' | 'offset'>) {
  const notes = useContext(MessageNotes)!
  const { answers, editing } = notes
  const saved = answers?.has(offset)
  const active = editing?.questions[editing.index].offset === offset
  return <NierButton variant="quiet" aria-label={`${label} ${saved ? '已批注' : '批注'}`}
    aria-expanded={active} onClick={event => {
      if (active) {
        notes.navigate({ ...editing })
        return
      }
      const questions = questionsIn(event.currentTarget.closest('article')!)
      enter(notes, questions, questions.findIndex(question => question.offset === offset))
    }}>
    {active ? '批注中' : saved ? '已批注' : '批注'}
  </NierButton>
}

export function ReaderAnswer({ end = Infinity }: { end?: number }) {
  const { editing, answers, ends } = useContext(MessageNotes)!
  if (editing?.questions[editing.index].end === end) return <AnswerEditor editing={editing} />
  const offset = ends?.get(end)
  const saved = offset === undefined ? undefined : answers?.get(offset)
  return saved && <div className="reader-question-answer"><strong>{saved.label}</strong> <span>{saved.text}</span></div>
}

function AnswerEditor({ editing }: { editing: Editing }) {
  const notes = useContext(MessageNotes)!
  const { id, questions, index } = editing
  const question = questions[index]
  const { label, offset } = question
  const field = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const last = index + 1 === questions.length

  useLayoutEffect(() => {
    const input = field.current!
    const title = input.closest('article')!.querySelector<HTMLElement>(`[data-question][data-offset="${offset}"]`)!
    trigger.current = title.querySelector('button')
    input.focus({ preventScroll: true })
    input.select()
    return positionAnswer(title, input)
  }, [editing, offset])

  function advance() {
    if (last) notes.finish()
    else enter(notes, questions, index + 1)
  }

  return <div className="reader-question-editor nier-form" onBlur={event => {
    const next = event.relatedTarget
    if (next instanceof Element && (event.currentTarget.contains(next) || next.closest('.reader-question-title button'))) return
    notes.navigate(null)
  }}>
    <strong>{label}</strong>
    <textarea ref={field} rows={1} aria-label={`${label} 批注内容`} defaultValue={notes.answers?.get(offset)?.text}
      placeholder="留空跳过" onChange={event => notes.annotate(id, question, event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return
        if (event.key === 'Tab') {
          event.preventDefault()
          if (!event.repeat) advance()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          notes.navigate(null)
          trigger.current!.focus({ preventScroll: true })
        } else if (event.key === 'ArrowUp' && index > 0 &&
          !event.currentTarget.value.slice(0, event.currentTarget.selectionStart).includes('\n')) {
          event.preventDefault()
          enter(notes, questions, index - 1)
        }
      }} />
    <NierButton onClick={advance}>{last ? '完成' : '下一题'}</NierButton>
  </div>
}
