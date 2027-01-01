/* From Uiverse.io by ElSombrero2 - https://uiverse.io/ElSombrero2/tricky-robin-67
 * MIT License, Copyright (c) ElSombrero2 (Rakotondrasoa Nirilala)
 */
import { useState, type ReactNode } from 'react'
import type { Task } from '../controllers/taskController'
import { BackgroundArt, useBackgrounds } from './BackgroundLibrary'
import { TaskLandscape, isLandscape, terrain } from './TaskLandscape'
import { TaskScenery } from './TaskScenery'
import './task-card.css'
import './handheld-task-card.css'

type FaceProps = {
  task: Pick<Task, 'id' | 'name' | 'cardStyle'>
  model: string
  thinking: string
  face: 'front' | 'back'
}

type TaskCardProps = Omit<FaceProps, 'face'> & {
  task: Task
  onLaunch?: () => void
  children: ReactNode
}

const visibleCards = new Set<Element>()

function syncMotion() {
  for (const card of visibleCards) card.toggleAttribute('data-playing', !document.hidden)
}

const viewport = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) visibleCards.add(target)
    else visibleCards.delete(target)
    target.toggleAttribute('data-playing', isIntersecting && !document.hidden)
  }
})

let observedCards = 0

function observeCard(card: HTMLElement | null) {
  if (!viewport || !card) return
  if (++observedCards === 1) document.addEventListener('visibilitychange', syncMotion)
  viewport.observe(card)
  return () => {
    viewport.unobserve(card)
    visibleCards.delete(card)
    if (--observedCards === 0) document.removeEventListener('visibilitychange', syncMotion)
  }
}

function CardSurface({ task, face, children, disabled, handheld }: Pick<FaceProps, 'task' | 'face'> & {
  children?: ReactNode; disabled?: boolean; handheld?: boolean
}) {
  const { backgrounds } = useBackgrounds()
  const selected = task.cardStyle?.[face] ?? 'default'
  const custom = backgrounds.get(selected)
  const scene = isLandscape(selected) ? selected : undefined
  let art: ReactNode
  if (custom) art = <BackgroundArt css={custom.css} />
  else if (face === 'front' || scene) {
    const landscape = scene ?? terrain(selected === 'default' ? task : { id: task.id })
    art = handheld ? landscape && <TaskScenery scene={landscape} />
      : <TaskLandscape scene={landscape} className="task-card__scene" />
  }
  return <div className={`task-card__${face}`} data-style={custom?.id ?? scene ?? 'default'}
    data-foreground={custom?.foreground} data-unavailable={disabled || undefined}>
    {art}
    {face === 'front' ? <>
      <h2>{task.name || 'Task'}</h2>
      {disabled && <span className="task-card__status">不可发起</span>}
    </> : children}
  </div>
}

function CardFace({ task, model, thinking, face, children, disabled }: FaceProps & { children?: ReactNode; disabled?: boolean }) {
  return <CardSurface task={task} face={face} disabled={disabled}>
    {face === 'back' && <>
      <strong aria-hidden="true">{task.name || 'Task'}</strong>
      <div className="task-card__info">
        <div>{model}</div>
        <div>思考：{thinking}</div>
      </div>
      <div className="task-card__actions">{children}</div>
    </>}
  </CardSurface>
}

export function HandheldTaskCard({ task, onLaunch, onMore }: {
  task: Task; onLaunch?: () => void; onMore: () => void
}) {
  return <li ref={observeCard} className="task-card task-card--handheld" data-testid="task-item" data-task-id={task.id}>
    <CardSurface handheld task={task} face="front" disabled={!onLaunch} />
    <button type="button" className="task-card__main" data-testid={onLaunch ? 'task-launch-agent' : undefined}
      aria-label={onLaunch ? `发起 Agent：${task.name}` : `查看 Task：${task.name}`} aria-haspopup="dialog" onClick={onLaunch ?? onMore} />
    <button type="button" className="task-card__more" aria-label={`更多操作：${task.name}`} aria-haspopup="dialog" onClick={onMore}>
      <svg aria-hidden="true" width="16" height="4" viewBox="0 0 16 4" fill="currentColor">
        <path d="M0 0h4v4H0zM6 0h4v4H6zM12 0h4v4h-4z" />
      </svg>
    </button>
  </li>
}

export function HandheldTaskBack({ task, children }: { task: Task; children: ReactNode }) {
  return <div ref={observeCard} className="task-card task-card--handheld">
    <CardSurface handheld task={task} face="back">{children}</CardSurface>
  </div>
}

export function TaskCardPreview(props: FaceProps) {
  return <div ref={observeCard} className="task-card task-card--preview" aria-hidden="true">
    <CardFace {...props} />
  </div>
}

export function TaskCard({ task, model, thinking, onLaunch, children }: TaskCardProps) {
  const [flipped, setFlipped] = useState(false)

  return <li ref={observeCard} className="task-card" data-testid="task-item" data-task-id={task.id} title={task.name}>
    {onLaunch && <button type="button" className="task-card__launch" data-testid="task-launch-agent"
      aria-label={`发起 Agent：${task.name}`} aria-haspopup="dialog" onClick={onLaunch} />}
    <button type="button" className="task-card__flip" aria-label={`翻转卡片：${task.name}`}
      aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M20 10a8 8 0 0 0-14-3L3 10m0-6v6h6m-5 4a8 8 0 0 0 14 3l3-3m0 6v-6h-6" />
      </svg>
    </button>
    <div className="task-card__content">
      <CardFace face="front" task={task} disabled={!onLaunch} model={model} thinking={thinking} />
      <CardFace face="back" task={task} disabled={!onLaunch} model={model} thinking={thinking}>{children}</CardFace>
    </div>
  </li>
}
