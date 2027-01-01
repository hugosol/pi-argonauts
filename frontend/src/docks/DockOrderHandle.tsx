import { useEffect, useRef, type PointerEvent } from 'react'
import type { DockMove } from './dockGroups'

// A fast touch drag can otherwise start a browser fling that consumes the next tap.
function bindTouchDrag(handle: HTMLButtonElement | null) {
  if (!handle) return
  const start = (event: TouchEvent) => {
    if (!handle.disabled && event.cancelable) event.preventDefault()
  }
  handle.addEventListener('touchstart', start, { passive: false })
  return () => handle.removeEventListener('touchstart', start)
}

type Drag = {
  pointerId: number
  startY: number
  source: HTMLElement
  destination?: HTMLElement
}

type Props = {
  id: string
  label?: string
  kind: 'group' | 'dock'
  disabled: boolean
  onMove: (move: DockMove, keyboard: boolean) => void
}

export function DockOrderHandle({ id, label, kind, disabled, onMove }: Props) {
  const current = useRef<Drag | null>(null)
  const group = kind === 'group'
  const selector = group ? '[data-group-id]' : '[data-dock-id]'

  function cancel() {
    current.current?.destination?.removeAttribute('data-drop')
    current.current = null
  }
  useEffect(() => cancel, [id, disabled])

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || current.current) return
    const handle = event.currentTarget
    // touchstart is cancelled to prevent flings, so native focus isn't guaranteed.
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    current.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      source: handle.closest<HTMLElement>(selector)!,
    }
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = current.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (!drag.destination && Math.abs(event.clientY - drag.startY) < 5) return
    drag.destination?.removeAttribute('data-drop')
    drag.destination = undefined
    const hit = document.elementFromPoint(event.clientX, event.clientY)
    const heading = hit?.closest<HTMLElement>('.dock-group__heading')
    const row = group ? heading?.closest<HTMLElement>(selector) : heading ?? hit?.closest<HTMLElement>(selector)
    if (!row || row === drag.source || row.closest('.dock-list') !== drag.source.closest('.dock-list')) return
    if (heading && !group) {
      if (heading.parentElement === drag.source.closest('.dock-group')) return
      heading.dataset.drop = 'append'
    } else {
      const rect = row.getBoundingClientRect()
      const after = group ? rect.top > drag.source.getBoundingClientRect().top : event.clientY >= rect.top + rect.height / 2
      row.dataset.drop = after ? 'after' : 'before'
    }
    drag.destination = row
  }

  function drop(row: HTMLElement, after: boolean, keyboard: boolean) {
    if (group) onMove({ kind, id, target: row.dataset.groupId! }, keyboard)
    else if (row.classList.contains('dock-group__heading')) {
      onMove({ kind: 'append', id, groupId: row.parentElement!.dataset.groupId || null }, keyboard)
    } else onMove({ kind, id, target: row.dataset.dockId!, after }, keyboard)
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const drag = current.current
    if (!drag || drag.pointerId !== event.pointerId) return
    // The page can move under a captured pointer without another pointermove.
    move(event)
    const row = drag.destination
    const after = row?.dataset.drop === 'after'
    cancel()
    if (row) drop(row, after, false)
  }

  return (
    <button
      type="button"
      ref={bindTouchDrag}
      className="dock-item__handle"
      disabled={disabled}
      aria-label={`${group ? '排序分组' : '排序'} ${label ?? id}`}
      aria-keyshortcuts="ArrowUp ArrowDown"
      title="拖动排序，或按上下方向键移动"
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onBlur={cancel}
      onKeyDown={event => {
        if (event.key === 'Escape') cancel()
        if (current.current || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        const source = event.currentTarget.closest(selector)!
        const down = event.key === 'ArrowDown'
        const row = down ? source.nextElementSibling : source.previousElementSibling
        if (row instanceof HTMLElement && row.matches(selector)) drop(row, down, true)
      }}
    />
  )
}
