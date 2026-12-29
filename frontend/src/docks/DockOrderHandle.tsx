import { useEffect, useRef, type PointerEvent } from 'react'
import type { DockMove } from './dockGroups'

// Pointer capture keeps the handle active even after it scrolls out of view.
function rowAt(rows: NodeListOf<HTMLElement>, y: number) {
  let first = 0
  let last = rows.length - 1
  while (first < last) {
    const mid = (first + last) >>> 1
    if (rows[mid].getBoundingClientRect().bottom > y) last = mid
    else first = mid + 1
  }
  return rows[first]
}

// A fast touch drag can start a browser fling that consumes the next tap, even with touch-action: none.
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
  y: number
  rows: NodeListOf<HTMLElement>
  source: HTMLElement
  destination?: HTMLElement
  frame: number | null
}

type Props = {
  id: string
  kind: DockMove['kind']
  disabled: boolean
  onMove: (move: DockMove) => void
}

export function DockOrderHandle({ id, kind, disabled, onMove }: Props) {
  const current = useRef<Drag | null>(null)
  const group = kind === 'group'
  const selector = group ? '[data-group-name]' : '[data-dock-id]'

  function cancel() {
    const drag = current.current
    if (!drag) return
    if (drag.frame !== null) cancelAnimationFrame(drag.frame)
    drag.destination?.removeAttribute('data-drop')
    current.current = null
  }
  useEffect(() => cancel, [id, disabled])

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || current.current) return
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const list = handle.closest('.dock-list')!
    current.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      y: event.clientY,
      rows: list.querySelectorAll<HTMLElement>(group ? selector : '[data-dock-id], [data-group-end]'),
      source: handle.closest<HTMLElement>(selector)!,
      frame: null,
    }
  }

  function update(drag: Drag) {
    const row = rowAt(drag.rows, drag.y)
    if (drag.destination !== row) {
      drag.destination?.removeAttribute('data-drop')
      drag.destination = row
    }
    if (row === drag.source) return
    const rect = row.getBoundingClientRect()
    const after = group ? rect.top > drag.source.getBoundingClientRect().top
      : row.hasAttribute('data-group-end') || drag.y >= rect.top + rect.height / 2
    row.dataset.drop = after ? 'after' : 'before'
  }

  function scroll(drag: Drag) {
    const edge = Math.min(72, window.innerHeight / 5)
    const distance = drag.y < edge ? drag.y - edge : Math.max(0, drag.y - window.innerHeight + edge)
    if (!distance) return
    const previous = window.scrollY
    window.scrollBy(0, Math.max(-20, Math.min(20, distance / 3)))
    if (window.scrollY === previous) return
    update(drag)
    drag.frame = requestAnimationFrame(() => {
      drag.frame = null
      scroll(drag)
    })
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = current.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.y = event.clientY
    if (!drag.destination && Math.abs(drag.y - drag.startY) < 5) return
    update(drag)
    if (drag.frame === null) scroll(drag)
  }

  function drop(row: HTMLElement, after: boolean) {
    if (group) onMove({ kind, name: id, target: row.dataset.groupName! })
    else onMove({ kind, id, target: row.dataset.groupEnd ?? row.dataset.dockId!, after })
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const drag = current.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const row = drag.destination
    const after = row?.dataset.drop === 'after'
    cancel()
    if (row && row !== drag.source) drop(row, after)
  }

  return (
    <button
      type="button"
      ref={bindTouchDrag}
      className="dock-item__handle"
      disabled={disabled}
      aria-label={`${group ? '排序分组' : '排序'} ${id}`}
      aria-keyshortcuts="ArrowUp ArrowDown"
      title="拖动排序，或按上下方向键移动"
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={event => {
        if (event.key === 'Escape') cancel()
        if (current.current || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        const source = event.currentTarget.closest(selector)!
        const down = event.key === 'ArrowDown'
        const row = down ? source.nextElementSibling : source.previousElementSibling
        if (row instanceof HTMLElement && row.matches(selector)) drop(row, down)
      }}
    />
  )
}
