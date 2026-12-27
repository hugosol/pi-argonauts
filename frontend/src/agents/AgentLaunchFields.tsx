import { useLayoutEffect, useRef, useState } from 'react'
import type { DockRegistration } from '../controllers/dockController'
import type { Task, TaskSelection } from '../controllers/taskController'

export type AgentLaunchOptions = Required<TaskSelection> & { prompt: string; sendInitialMessage?: boolean }

export function AgentInitialMessageField({ value, disabled, onChange }: {
  value: boolean; disabled: boolean; onChange: (value: boolean) => void
}) {
  return <>
    <label className="dock-form__label">
      <input type="checkbox" checked={value} disabled={disabled} onChange={event => onChange(event.target.checked)} /> 发送初始指示
    </label>
    {!value && <p className="dock-dialog__hint">仅启动会话并加载环境，等待用户输入。</p>}
  </>
}

export function agentTaskSelection(task: Task, override?: Partial<TaskSelection>) {
  const value = { ...task, ...override }
  return { harness: value.harness, suite: value.suite ?? null, model: value.model, thinking: value.thinking, skill: value.skill }
}

export function AgentDockField({ id, value, docks, disabled = false, prefilled, onChange }: {
  id: string; value: string; docks: DockRegistration[] | null; disabled?: boolean; prefilled?: boolean; onChange: (value: string) => void
}) {
  const unavailable = docks !== null && value !== '' && !docks.some(dock => dock.id === value)
  return <>
    <label className="dock-form__label" htmlFor={id}>Dock</label>
    <select id={id} className="dock-form__input dock-form__select" data-testid={id} value={value} data-prefilled={prefilled || undefined}
      onChange={event => onChange(event.target.value)} disabled={docks === null || disabled} aria-invalid={unavailable}>
      <option value="">请选择已登记 Dock</option>
      {value !== '' && (docks === null || unavailable) && <option value={value} disabled>{value}</option>}
      {docks?.map(dock => <option key={dock.id} value={dock.id}>{dock.id}</option>)}
    </select>
  </>
}

type TextField = { id: string; value: string; disabled: boolean; onChange: (value: string) => void }

export function AgentInputField({ id, value, disabled, onChange, label = '初始 input（可为空）' }: TextField & { label?: string }) {
  return <>
    <label className="dock-form__label" htmlFor={id}>{label}</label>
    <textarea id={id} className="dock-form__input agent-input" data-testid={id} rows={4} value={value}
      onChange={event => onChange(event.target.value)} disabled={disabled} spellCheck={false} />
  </>
}

/** Keep the same textarea (and its undo stack) in both writing layouts. */
export function AgentComposer({ id, value, disabled, onChange, label, keyboardOpen }: TextField & { label: string; keyboardOpen: boolean }) {
  const input = useRef<HTMLTextAreaElement>(null)
  const [manual, setManual] = useState(false)
  const [editing, setEditing] = useState(false)
  const focused = manual || (keyboardOpen && editing)
  const scroll = useRef<{ editor: number; panel: number; expanded?: number } | null>(null)
  function rememberPosition() {
    const field = input.current!
    scroll.current = { editor: field.scrollTop, panel: field.closest('.agent-dialog__scroll')!.scrollTop }
  }
  function toggle() {
    const field = input.current!
    if (!focused) rememberPosition()
    else if (scroll.current && field.scrollTop !== scroll.current.expanded) {
      const atEnd = field.scrollTop + field.clientHeight >= field.scrollHeight - 1
      scroll.current.editor = atEnd ? field.scrollHeight : field.scrollTop
      scroll.current.expanded = field.scrollTop
    }
    if (focused && keyboardOpen) {
      setEditing(false)
      field.blur()
    } else {
      field.focus({ preventScroll: true })
    }
    setManual(!focused)
  }
  useLayoutEffect(() => {
    const field = input.current!
    const saved = scroll.current
    if (!saved) return
    if (focused) {
      field.scrollTop = saved.editor
      saved.expanded = field.scrollTop
    } else {
      field.closest('.agent-dialog__scroll')!.scrollTop = saved.panel
      // A taller editor can clamp scrollTop without the writer scrolling.
      if (field.scrollTop === saved.expanded) field.scrollTop = saved.editor
    }
  }, [focused])
  useLayoutEffect(() => {
    if (focused || typeof ResizeObserver === 'undefined' || CSS.supports('field-sizing', 'content')) return
    const field = input.current!
    let width = field.offsetWidth
    function fit() {
      field.style.height = 'auto'
      field.style.height = (field.scrollHeight + field.offsetHeight - field.clientHeight) + 'px'
    }
    const observer = new ResizeObserver(() => {
      if (width !== field.offsetWidth) {
        width = field.offsetWidth
        fit()
      }
    })
    fit()
    observer.observe(field)
    field.addEventListener('input', fit)
    return () => {
      observer.disconnect()
      field.removeEventListener('input', fit)
      field.style.removeProperty('height')
    }
  }, [focused])
  return <div className="agent-composer" data-focused={focused || undefined} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false)
  }} onKeyDown={event => {
    if (focused && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      toggle()
    }
  }}>
    <label className="dock-form__label" htmlFor={id}>{label}</label>
    {focused && !manual ? <button key="done" type="button" onMouseDown={event => event.preventDefault()} onClick={toggle}>完成</button> :
    <button type="button" disabled={disabled} aria-pressed={manual} onClick={toggle}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d={focused ? 'M1 5h4V1m6 0v4h4M1 11h4v4m6 0v-4h4' : 'M2 6V2h4m4 0h4v4M2 10v4h4m4 0h4v-4'} />
      </svg>
      {focused ? '退出专注编辑' : '专注编辑'}
    </button>}
    <textarea ref={input} id={id} className="dock-form__input agent-input" data-testid={id} rows={5} value={value}
      onFocus={() => {
        if (!manual) rememberPosition()
        setEditing(true)
      }}
      placeholder="输入本次 Agent 的补充说明…" onChange={event => onChange(event.target.value)} disabled={disabled} spellCheck={false} />
  </div>
}

export function AgentPrompt({ value, id, disabled, onChange }: { value: string } & (
  | { id?: never; disabled?: never; onChange?: never }
  | { id: string; disabled: boolean; onChange: (value: string) => void }
)) {
  if (!onChange) return <details><summary>Task prompt</summary><pre>{value}</pre></details>
  return <>
    <label className="dock-form__label" htmlFor={id}>Task prompt</label>
    <textarea id={id} className="dock-form__input agent-input" rows={4} value={value}
      onChange={event => onChange(event.target.value)} disabled={disabled} spellCheck={false} />
  </>
}
