import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import type { HistoryTag } from '../controllers/agentController'
import './history-tags.css'

type TagInputProps = {
  mode: 'edit' | 'search'
  label: string
  placeholder: string
  library: HistoryTag[]
  selected: string[]
  value: string
  onChange: (value: string) => void
  onSelect: (names: string[], value: string) => void
  onCompositionStart?: () => void
  onCompositionEnd?: (value: string) => void
  onDelete?: (name: string) => Promise<void>
  disabled?: boolean
}

type Menu = { source: 'matches' | 'all'; active?: string }

// Match the library's SQLite NOCASE identity without folding non-ASCII letters.
function tagKey(name: string) {
  return name.trim().replace(/[A-Z]/g, letter => letter.toLowerCase())
}

export function toggleTag(names: string[], name: string): string[] {
  const key = tagKey(name)
  if (!key) return names
  return names.some(item => tagKey(item) === key)
    ? names.filter(item => tagKey(item) !== key) : [...names, name.trim()]
}

export function tagTooLong(value: string) {
  return /^.{33}/su.test(value.trim())
}

export function includeTypedTag(selected: string[], value: string, library: HistoryTag[]) {
  const key = tagKey(value)
  if (!key || selected.some(name => tagKey(name) === key)) return selected
  return [...selected, library.find(tag => tagKey(tag.name) === key)?.name ?? value.trim()]
}

function TagChip({ name, library, onClick, removable, disabled }: {
  name: string
  library: HistoryTag[]
  onClick?: (name: string) => void
  removable?: boolean
  disabled?: boolean
}) {
  const color = library.find(tag => tag.name === name)?.color
  const style = { '--tag-color': color } as CSSProperties
  if (!onClick) return <span className="history-tag" style={style}>{name}</span>
  return <button type="button" className="history-tag" style={style} disabled={disabled}
    aria-label={removable ? `移除标签 ${name}` : undefined} onClick={() => onClick(name)}>
    <span>{name}</span>{removable && <X size={14} aria-hidden="true" />}
  </button>
}

export function TagList({ tags, library, onToggle }: {
  tags?: string[]
  library: HistoryTag[]
  onToggle?: (name: string) => void
}) {
  if (!tags?.length) return null
  return <span className="history-tags">
    {tags.map(name => <TagChip key={name} name={name} library={library} onClick={onToggle} />)}
  </span>
}

function positionMenu(field: HTMLElement, menu: HTMLElement) {
  const rect = field.getBoundingClientRect()
  const viewport = window.visualViewport
  const top = viewport?.offsetTop ?? 0
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const above = rect.top - top
  const below = bottom - rect.bottom
  const flip = below < 240 && above > below
  const width = Math.min(Math.max(240, rect.width), window.innerWidth - 16)
  menu.style.width = `${width}px`
  menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`
  menu.style.top = flip ? 'auto' : `${rect.bottom + 4}px`
  menu.style.bottom = flip ? `${window.innerHeight - rect.top + 4}px` : 'auto'
  menu.style.maxHeight = `min(16rem, ${Math.max(0, (flip ? above : below) - 12)}px)`
}

export function TagInput({ mode, label, placeholder, library, selected, value, onChange, onSelect,
  onCompositionStart, onCompositionEnd, onDelete, disabled }: TagInputProps) {
  const input = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const id = useId()
  const [menu, setMenu] = useState<Menu>()
  const [deletion, setDeletion] = useState<{ name: string; status: 'pending' | 'failed' }>()
  const search = mode === 'search'
  const draft = value.trim()
  const tooLong = !search && tagTooLong(value)
  const filter = menu?.source === 'all' ? '' : tagKey(draft)
  const options = useMemo(() => {
    const keys = new Set(selected.map(tagKey))
    return library.filter(tag => (!search || tag.count > 0) && (!filter || tagKey(tag.name).includes(filter)))
      .map(tag => ({ tag, chosen: keys.has(tagKey(tag.name)) }))
      .sort((a, b) => Number(b.chosen) - Number(a.chosen) || b.tag.count - a.tag.count)
  }, [library, selected, filter, search])
  const open = !disabled && !!menu && (menu.source === 'all' || options.length > 0)
  const active = menu?.active ? options.findIndex(({ tag }) => tag.name === menu.active) : -1
  const activeId = open && active >= 0 ? `${id}-${active}` : undefined

  useLayoutEffect(() => {
    if (disabled) setMenu(undefined)
    if (!open) return
    const anchor = field.current!
    const popup = list.current!
    function position() { positionMenu(anchor, popup) }
    function scroll(event: Event) {
      if (popup.contains(event.target as Node)) return
      const rect = anchor.getBoundingClientRect()
      if (rect.bottom < 0 || rect.top > window.innerHeight) setMenu(undefined)
      else position()
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    window.addEventListener('resize', position)
    window.visualViewport?.addEventListener('resize', position)
    document.addEventListener('scroll', scroll, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('resize', position)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [open, disabled])

  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
    else if (list.current) list.current.scrollTop = 0
  }, [activeId, filter])

  function select(names: string[], text: string) {
    input.current?.focus({ preventScroll: true })
    setMenu(undefined)
    onSelect(names, text)
  }

  function choose(name: string) {
    select(toggleTag(selected, name), menu?.source === 'all' ? value : '')
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!options.length) return
      const index = event.key === 'ArrowDown' ? (active + 1) % options.length : active <= 0 ? options.length - 1 : active - 1
      setMenu({ source: menu?.source ?? 'matches', active: options[index].tag.name })
    } else if (event.key === 'Enter') {
      if (active >= 0) choose(options[active].tag.name)
      else if (search || !draft) setMenu(undefined)
      else if (!tooLong) select(includeTypedTag(selected, draft, library), '')
    } else if (event.key === 'Backspace' && !value && selected.length) {
      select(selected.slice(0, -1), '')
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  async function deleteUnused(name: string) {
    if (!onDelete || !window.confirm(`确定从标签库删除未使用的标签「${name}」？取消编辑不会恢复它。`)) return
    input.current?.focus({ preventScroll: true })
    setDeletion({ name, status: 'pending' })
    try {
      await onDelete(name)
      setDeletion(undefined)
    } catch {
      setDeletion({ name, status: 'failed' })
    }
  }

  return <div className="history-tag-input" data-mode={mode} ref={field}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined) }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !menu || composing.current || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      input.current?.focus({ preventScroll: true })
      setMenu(undefined)
    }}>
    <div className="history-tag-input__field">
      <div className="history-tag-input__tokens">
        {selected.map(name => <TagChip key={name} name={name} library={library} removable disabled={disabled}
          onClick={item => select(toggleTag(selected, item), value)} />)}
        <input ref={input} type={search ? 'search' : 'text'} role={search ? 'searchbox' : 'combobox'}
          aria-label={label} placeholder={placeholder} disabled={disabled} value={value} autoComplete="off"
          aria-autocomplete="list" aria-expanded={search ? undefined : open} aria-controls={open ? id : undefined}
          aria-activedescendant={activeId} aria-invalid={tooLong || undefined} aria-describedby={tooLong ? `${id}-error` : undefined}
          onFocus={() => setMenu({ source: 'matches' })} onClick={() => { if (!menu) setMenu({ source: 'matches' }) }}
          onChange={event => { setMenu({ source: 'matches' }); onChange(event.currentTarget.value) }}
          onCompositionStart={() => { composing.current = true; onCompositionStart?.() }}
          onCompositionEnd={event => { composing.current = false; onCompositionEnd?.(event.currentTarget.value) }}
          onKeyDown={navigate} />
      </div>
      {search && (!!value || selected.length > 0) && <button type="button" className="history-tag-action" disabled={disabled}
        aria-label="清空搜索" onClick={() => select([], '')}><X size={16} aria-hidden="true" /></button>}
      <button type="button" className="history-tag-action" disabled={disabled} aria-label="全部标签"
        aria-expanded={open} aria-controls={open ? id : undefined} aria-haspopup="listbox" onClick={() => {
          input.current?.focus({ preventScroll: true })
          setMenu(menu?.source === 'all' ? undefined : { source: 'all' })
        }}><ChevronDown size={16} aria-hidden="true" /></button>
    </div>
    {tooLong && <div id={`${id}-error`} role="alert">标签名不能超过 32 个字符。</div>}
    {deletion?.status === 'failed' && <div role="alert">删除标签「{deletion.name}」失败，请确认它仍未被使用。</div>}
    {open && <div className="history-tag-menu" ref={list} id={id} role="listbox" aria-label="标签列表" aria-multiselectable="true"
      onMouseDown={event => event.preventDefault()}>
      {!options.length && <div className="history-tag-menu__empty">暂无可选标签</div>}
      {options.map(({ tag, chosen }, index) => <div key={tag.name} className="history-tag-menu__row" data-unused={tag.count === 0}>
        <div role="option" id={`${id}-${index}`} aria-label={tag.name} aria-selected={chosen}
          data-active={active === index} onClick={() => choose(tag.name)}>
          <span className="history-tag-menu__dot" style={{ backgroundColor: tag.color }} />
          <span className="history-tag-menu__name">{tag.name}</span>
          <span className="history-tag-menu__count">{tag.count}</span>
          {chosen && <Check size={15} aria-hidden="true" />}
        </div>
        {!search && !tag.count && onDelete && <button type="button" className="history-tag-action"
          aria-label={`删除标签 ${tag.name}`} disabled={deletion?.status === 'pending'} onClick={() => void deleteUnused(tag.name)}>
          <X size={14} aria-hidden="true" />
        </button>}
      </div>)}
    </div>}
  </div>
}
