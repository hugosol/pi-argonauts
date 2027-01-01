import { useMemo, useRef, type ReactNode } from 'react'
import { groupItems } from '../app/entityGroups'
import type { Task } from '../controllers/taskController'
import './chapters.css'

const digits = [[100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const
function numeral(number: number) {
  if (number >= 400) return String(number)
  let text = ''
  for (const [unit, letter] of digits) {
    while (number >= unit) { text += letter; number -= unit }
  }
  return text
}

export function TaskChapters({ all, items, cards, children }: {
  all: Task[]; items: Task[]; cards: boolean; children: (task: Task) => ReactNode
}) {
  const chapters = useMemo(() => groupItems(all, task => task.group), [all])
  const visible = new Set(items)
  const folded = useRef(new Set<string | null>())
  return chapters.map(({ name, items: tasks }, index) => {
    const entries = tasks.filter(task => visible.has(task))
    if (!entries.length) return null
    const title = name === null ? '未分组' : `组：${name}`
    return <details key={name === null ? 'ungrouped' : `group:${name}`} className="entity-group task-chapter"
      open={!folded.current.has(name)} onToggle={event => {
        if (event.currentTarget.open) folded.current.delete(name)
        else folded.current.add(name)
      }}>
      <summary aria-label={`${title}（${entries.length}）`}>
        <span className="act-banner" title={name === null ? '外传' : `第 ${index + 1} 幕`}>
          {name === null ? <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor"><path d="M9 0l2 7 6 2-6 2-2 7-2-7-6-2 6-2Z" /></svg> : numeral(index + 1)}
        </span>
        <span className="act-name">{name ?? '未分组'}</span>
        <span className="entity-group__count">（{entries.length}）</span>
        <span className="act-rule" />
      </summary>
      <ul className={cards ? 'task-cards' : 'task-list'}>{entries.map(children)}</ul>
    </details>
  })
}
