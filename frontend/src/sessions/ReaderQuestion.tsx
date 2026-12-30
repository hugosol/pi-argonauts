import { createContext, useContext, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { questionLabel } from '../agents/readerSemantics'
import type { ProseRenderer } from '../agents/ConsoleMarkdown'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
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

export function enterQuestion(notes: MessageNotes, questions: Question[], index: number) {
  const question = questions[index]
  if (!notes.answers?.has(question.offset)) notes.annotate(notes.id, question, '是')
  notes.navigate({ id: notes.id, questions, index })
}

export const ReaderProse: ProseRenderer = ({ source, offset, separator, children }) => {
  if (separator) return <><ReaderAnswer end={offset} />{children}</>
  const label = questionLabel(source)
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
    aria-expanded={active} onMouseDown={event => {
      // Moving focus before click can dismiss the keyboard and shift the tapped question.
      if (document.activeElement?.matches('.mobile-composer textarea')) event.preventDefault()
    }} onClick={event => {
      if (active) {
        notes.navigate({ ...editing })
        return
      }
      const questions = questionsIn(event.currentTarget.closest('article')!)
      enterQuestion(notes, questions, questions.findIndex(question => question.offset === offset))
    }}>
    {active ? '批注中' : saved ? '已批注' : '批注'}
  </NierButton>
}

export function ReaderAnswer({ end = Infinity }: { end?: number }) {
  const { editing, answers, ends } = useContext(MessageNotes)!
  const offset = ends?.get(end)
  const saved = offset === undefined ? undefined : answers?.get(offset)
  const answer = saved && <div className="reader-question-answer"><strong>{saved.label}</strong> <span>{saved.text}</span></div>
  return editing?.questions[editing.index].end === end ? <ActiveAnswer editing={editing}>{answer}</ActiveAnswer> : answer
}

function ActiveAnswer({ editing, children }: { editing: Editing; children: ReactNode }) {
  return useIsMobile() ? children : <AnswerEditor editing={editing} />
}

export function answerShortcut(event: KeyboardEvent<HTMLTextAreaElement>, index: number) {
  if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return
  if (event.key === 'Tab') {
    event.preventDefault()
    if (!event.repeat) return 'next'
  } else if (event.key === 'Escape') {
    event.preventDefault()
    return 'exit'
  } else if (event.key === 'ArrowUp' && index > 0 &&
    !event.currentTarget.value.slice(0, event.currentTarget.selectionStart).includes('\n')) {
    event.preventDefault()
    return 'previous'
  }
  return undefined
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
    else enterQuestion(notes, questions, index + 1)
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
        const action = answerShortcut(event, index)
        if (action === 'next') advance()
        if (action === 'previous') enterQuestion(notes, questions, index - 1)
        if (action === 'exit') {
          notes.navigate(null)
          trigger.current!.focus({ preventScroll: true })
        }
      }} />
    <NierButton onClick={advance}>{last ? '完成' : '下一题'}</NierButton>
  </div>
}
