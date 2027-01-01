import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { dockSections } from '../docks/dockGroups'
import { GroupMark, DockIcon } from '../docks/DockArt'
import { useDockSymbols } from '../docks/useDockSymbols'
import type { DockSummary } from '../controllers/dockGitController'
import { groupItems } from '../app/entityGroups'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import type { Task } from '../controllers/taskController'
import type { DockRegistration, DockStyle } from '../controllers/dockController'
import './launch-picker.css'

type DockField = {
  id?: string
  label: string
  empty?: string
  missing?: string
  showPath?: boolean
  invalid?: boolean
  required?: boolean
  title?: string
}

type PickerProps = {
  value: string
  onChange: (value: string) => void
  disabled: boolean
  prefilled: boolean
} & (
  | { kind: 'task'; items: readonly Task[] | null }
  | { kind: 'dock'; items: readonly DockRegistration[] | null; field?: DockField }
)

type Entry = Task | DockRegistration
type Cursor = { index: number; entry: Entry } | 'clear' | null

function cursorIndex(entries: readonly Entry[], cursor: Cursor, selected: number) {
  if (cursor === null) return selected
  if (cursor === 'clear') return entries.length
  const { index, entry } = cursor
  // A recent item can also occur in its original group. Keep that exact occurrence
  // while possible, but never confirm a different working directory after a refresh.
  if (entries[index] === entry) return index
  return entries.findIndex(item => item.id === entry.id &&
    (!('path' in entry) || ('path' in item && item.path === entry.path)))
}

type Section = { name: string; style?: DockStyle; items: readonly Entry[] }
const recentKeys = { task: 'pi-argonauts:launch:tasks', dock: 'pi-argonauts:launch:docks' }

function recentIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids)) {
      return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))].slice(0, 3)
    }
  } catch { /* Local preferences may be unavailable or damaged. */ }
  return []
}

export function rememberLaunch(taskId: string, dockId: string) {
  for (const [key, id] of [[recentKeys.task, taskId], [recentKeys.dock, dockId]]) {
    if (!id) continue
    const previous = recentIds(key)
    if (previous[0] === id) continue
    try {
      localStorage.setItem(key, JSON.stringify([id, ...previous.filter(item => item !== id)].slice(0, 3)))
    } catch { /* Storage restrictions must not affect a successful launch. */ }
  }
}

function sectionsFor(props: PickerProps, recent: readonly string[]): Section[] {
  const groups: Section[] = props.kind === 'task'
    ? groupItems(props.items ?? [], task => task.group).map(({ name, items }) => ({ name: name ?? '未分组', items }))
    : props.items?.some(dock => dock.group)
      ? dockSections(props.items, dock => dock.group).map(({ group, items }) => ({
          name: group ? '组：' + group.name : '未分组', style: group?.style, items,
        }))
      : [{ name: '全部 Dock', items: props.items ?? [] }]
  const available = recent.map(id => props.items?.find(entry => entry.id === id)).filter(entry => entry !== undefined)
  if (available.length) groups.unshift({ name: '最近使用', items: available })
  return groups
}

function EntryLabel({ entry, symbols, showPath }: { entry: Entry; symbols: WeakMap<DockRegistration, DockSummary>; showPath?: boolean }) {
  return 'harness' in entry
    ? <><span>{entry.name}</span><small>{entry.harness}</small></>
    : <><DockIcon summary={symbols.get(entry)} /><span>{entry.id}{showPath && ' · ' + entry.path}</span></>
}

function anchorList(trigger: HTMLButtonElement, list: HTMLDivElement) {
  const rect = trigger.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom
  const above = below < 240 && rect.top > below
  list.style.width = `${rect.width}px`
  list.style.left = `${rect.left}px`
  list.style.top = above ? 'auto' : `${rect.bottom + 4}px`
  list.style.bottom = above ? `${window.innerHeight - rect.top + 4}px` : 'auto'
  list.style.maxHeight = `min(27rem, ${(above ? rect.top : below) - 16}px)`
}

export function LaunchPicker(props: PickerProps) {
  const { kind, items, value, onChange, prefilled } = props
  const field = props.kind === 'dock' ? props.field : undefined
  const uniqueId = useId()
  const id = field ? field.id ?? uniqueId : kind === 'task' ? 'task' : 'agent-dock'
  const label = field?.label ?? (kind === 'task' ? 'Task' : 'Dock')
  const selected = items?.find(item => item.id === value)
  const invalid = items !== null && !!value && !selected
  const disabled = props.disabled || (!field && (items === null || (!items.length && !value)))
  const placeholder = items === null ? `正在读取 ${label}……`
    : items.length === 0 ? (kind === 'task' ? '没有可用的 Task' : '尚未登记 Dock')
    : kind === 'task' ? '请选择 Task' : '请选择已登记 Dock'
  const mobile = useIsMobile()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [recent, setRecent] = useState<string[] | null>(null)
  const [cursor, setCursor] = useState<Cursor>(null)
  const open = recent !== null && !disabled
  const symbols = useDockSymbols(props.kind === 'dock' ? props.items : null, open)
  const groups = useMemo(() => recent === null ? [] : sectionsFor(props, recent), [kind, items, recent])
  const entries = useMemo(() => groups.flatMap(group => group.items), [groups])
  const selectedIndex = entries.findIndex(entry => entry.id === value)
  const active = cursorIndex(entries, cursor, selectedIndex)
  const listId = `${id}-options`
  const activeId = open && active >= 0 ? `${listId}-${active}` : undefined

  function show(edge?: 'first' | 'last') {
    const ids = field ? [] : recentIds(recentKeys[kind])
    const first = edge === 'first' ? sectionsFor(props, ids)[0]?.items[0] : undefined
    setRecent(ids)
    setCursor(first ? { entry: first, index: 0 } : edge ? 'clear' : null)
  }

  function pointAt(index: number) {
    const entry = entries[index]
    setCursor(entry ? { entry, index } : 'clear')
  }

  function dismiss() {
    // The opener is inert until the nested mobile dialog leaves the top layer.
    panel.current?.close()
    setRecent(null)
    trigger.current?.focus({ preventScroll: true })
  }

  function choose(next: string) {
    dismiss()
    if (next !== value) onChange(next)
  }

  useLayoutEffect(() => {
    if (disabled) setRecent(null)
    if (!open) return
    const button = trigger.current!
    const menu = list.current!
    if (mobile) {
      const dialog = panel.current!
      dialog.showModal()
      menu.focus({ preventScroll: true })
      return () => dialog.close()
    }

    button.focus({ preventScroll: true })
    function position() { anchorList(button, menu) }
    function scroll(event: Event) {
      // Bringing a field into view can deliver its scroll event after the menu opens.
      if (menu.contains(event.target as Node)) return
      const rect = button.getBoundingClientRect()
      if (rect.bottom < 0 || rect.top > window.innerHeight) setRecent(null)
      else position()
    }
    function outside(event: Event) {
      const target = event.target as Node
      if (!menu.contains(target) && !button.contains(target)) setRecent(null)
    }
    position()
    window.addEventListener('resize', position)
    document.addEventListener('scroll', scroll, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', scroll, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [disabled, open, mobile])

  useLayoutEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') return
    const menu = list.current!
    // Sticky headings must fit the space reserved when scrolling to a keyboard target.
    const inset = parseFloat(getComputedStyle(menu).scrollPaddingTop)
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) target.toggleAttribute('data-wrapped', contentRect.height > inset)
    })
    menu.querySelectorAll('.launch-picker__heading').forEach(heading => observer.observe(heading))
    return () => observer.disconnect()
  }, [open, groups, mobile])

  useLayoutEffect(() => {
    if (!activeId) return
    const option = document.getElementById(activeId)
    const heading = option?.previousElementSibling
    // Include the group name at its first entry, but give the option priority on short screens.
    if (heading?.classList.contains('launch-picker__heading')) heading.scrollIntoView?.({ block: 'nearest' })
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId, mobile, groups])

  function navigate(event: KeyboardEvent) {
    const key = event.key
    if (key === 'Escape' && open) dismiss()
    else if (key === 'Enter' || key === ' ') {
      if (!open) show()
      else if (active >= 0) choose(entries[active]?.id ?? '')
    } else if (key === 'Home' || key === 'End') {
      if (!open) show(key === 'Home' ? 'first' : 'last')
      else pointAt(key === 'Home' ? 0 : entries.length)
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ArrowRight') {
      const forward = key === 'ArrowDown' || key === 'ArrowRight'
      if (!open) {
        show(selected ? undefined : forward ? 'first' : 'last')
      } else {
        pointAt(Math.max(0, Math.min(entries.length, active + (forward ? 1 : -1))))
      }
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  let index = 0
  const options = open && <div ref={list} className="launch-picker__list" id={listId} role="listbox" aria-label={label}
    data-kind={kind} tabIndex={mobile ? 0 : -1} aria-activedescendant={mobile ? activeId : undefined}
    onKeyDown={navigate} onMouseDown={event => event.preventDefault()}>
    {groups.map((group, groupIndex) => <div role="group" key={groupIndex} aria-label={group.name} className="launch-picker__group">
      <div className="launch-picker__heading" aria-hidden="true">{group.style && <GroupMark style={group.style} />}{group.name}</div>
      {group.items.map(entry => {
        const option = index++
        return <div role="option" key={entry.id} data-value={entry.id} id={`${listId}-${option}`}
          aria-selected={option === selectedIndex} data-active={cursor !== null && option === active || undefined}
          onClick={() => choose(entry.id)}><EntryLabel entry={entry} symbols={symbols} showPath={field?.showPath} /></div>
      })}
    </div>)}
    <div role="option" id={`${listId}-${entries.length}`} data-value="" aria-selected={!value}
      data-active={active === entries.length || undefined} onClick={() => choose('')}>{field?.empty ?? '清除选择'}</div>
  </div>

  return <>
    <label className="dock-form__label" htmlFor={id}>{label}</label>
    <button type="button" ref={trigger} role="combobox" id={id} data-testid={field ? field.id : id} className="launch-picker" title={field?.title} aria-required={field?.required}
      value={value} disabled={disabled} data-prefilled={prefilled && !!value || undefined} aria-invalid={field?.invalid || invalid}
      aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={!mobile ? activeId : undefined}
      onClick={open ? dismiss : () => show()} onKeyDown={navigate}>
      {selected ? <EntryLabel entry={selected} symbols={symbols} showPath={field?.showPath} /> :
        <span>{value ? value + (invalid ? field?.missing ?? '' : '') : field?.empty ?? placeholder}</span>}
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </button>
    {mobile && open ? <dialog ref={panel} className="launch-picker__panel" aria-label={`选择 ${label}`}
      onCancel={event => { event.preventDefault(); dismiss() }}>
      <strong>选择 {label}</strong>
      {options}
      <NierButton onClick={dismiss}>取消</NierButton>
    </dialog> : options}
  </>
}
