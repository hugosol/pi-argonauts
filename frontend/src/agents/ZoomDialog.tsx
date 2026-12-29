import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NierButton } from '../app/NierButton'
import './conversation-picture.css'

type Props = {
  label: string
  onClose: () => void
  actions?: ReactNode
  gallery?: { index: number; count: number; onChange: (index: number) => void }
  children: (transform: string) => ReactNode
}

type Point = { x: number; y: number }
const initialView = { x: 0, y: 0, scale: 1 }

export function ZoomDialog({ label, onClose, actions, gallery, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(initialView)
  const contacts = useRef<Map<number, Point> | null>(null)
  const pointers = contacts.current ??= new Map<number, Point>()

  function reset() {
    pointers.clear()
    setView(initialView)
  }

  function step(delta: number) {
    if (!gallery) return
    reset()
    gallery.onChange((gallery.index + delta + gallery.count) % gallery.count)
  }

  function pan(dx: number, dy: number) {
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  // Keep the point under the wheel or pinch midpoint fixed as the scale changes.
  function zoom(factor: number, x = 0, y = 0, dx = 0, dy = 0) {
    setView(current => {
      const scale = Math.max(0.25, Math.min(8, current.scale * factor))
      const ratio = scale / current.scale
      return { scale, x: x + (current.x - x) * ratio + dx, y: y + (current.y - y) * ratio + dy }
    })
  }

  function move({ pointerId, clientX, clientY, currentTarget }: PointerEvent<HTMLDivElement>) {
    const point = pointers.get(pointerId)
    if (!point) return
    const dx = clientX - point.x
    const dy = clientY - point.y
    if (pointers.size === 1) pan(dx, dy)
    else {
      const [a, b] = pointers.values()
      const other = a === point ? b : a
      const before = Math.hypot(point.x - other.x, point.y - other.y)
      const after = Math.hypot(clientX - other.x, clientY - other.y)
      const rect = currentTarget.getBoundingClientRect()
      zoom(before ? after / before : 1,
        (point.x + other.x - rect.width) / 2 - rect.left,
        (point.y + other.y - rect.height) / 2 - rect.top, dx / 2, dy / 2)
    }
    point.x = clientX
    point.y = clientY
  }

  function release({ pointerId }: PointerEvent<HTMLDivElement>) {
    pointers.delete(pointerId)
  }

  useLayoutEffect(() => {
    const element = dialog.current!
    const viewport = stage.current!
    const opener = document.activeElement
    element.showModal()
    function wheel(event: WheelEvent) {
      event.preventDefault()
      if (!event.deltaY) return
      const rect = viewport.getBoundingClientRect()
      zoom(event.deltaY < 0 ? 1.25 : 0.8, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2)
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => {
      viewport.removeEventListener('wheel', wheel)
      element.close()
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [])

  return createPortal(<dialog ref={dialog} className="picture-viewer" aria-label={label}
    aria-description={`${gallery ? '左右方向键切换图片，Shift 加方向键平移。' : '方向键平移。'}加减键缩放，0 重置，Esc 关闭。`}
    onKeyDown={event => {
      if (event.key === 'Escape') event.stopPropagation()
      if (event.altKey || event.ctrlKey || event.metaKey) return
      switch (event.key) {
        case 'ArrowLeft':
        case 'ArrowRight': {
          const direction = event.key === 'ArrowLeft' ? -1 : 1
          if (gallery && !event.shiftKey) step(direction)
          else pan(direction * 40, 0)
          break
        }
        case 'ArrowUp': pan(0, -40); break
        case 'ArrowDown': pan(0, 40); break
        case '+': case '=': zoom(1.25); break
        case '-': zoom(0.8); break
        case '0': reset(); break
        default: return
      }
      event.preventDefault()
      event.stopPropagation()
    }}
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }}>
    <div className="picture-controls">
      {gallery && <div className="picture-navigation" title="左右方向键切换图片，按住 Shift 并使用方向键平移">
        <NierButton variant="quiet" aria-label="上一张" aria-keyshortcuts="ArrowLeft" onClick={() => step(-1)}>‹</NierButton>
        <output aria-label="图片序号">{gallery.index + 1} / {gallery.count}</output>
        <NierButton variant="quiet" aria-label="下一张" aria-keyshortcuts="ArrowRight" onClick={() => step(1)}>›</NierButton>
      </div>}
      <div className="picture-zoom">
        <NierButton aria-label="缩小" aria-keyshortcuts="-" disabled={view.scale <= 0.25} onClick={() => zoom(0.8)}>−</NierButton>
        <output aria-label="缩放比例">{Math.round(view.scale * 100)}%</output>
        <NierButton aria-label="放大" aria-keyshortcuts="+" disabled={view.scale >= 8} onClick={() => zoom(1.25)}>+</NierButton>
        <NierButton variant="quiet" aria-keyshortcuts="0" disabled={view.x === 0 && view.y === 0 && view.scale === 1}
          onClick={reset}>重置</NierButton>
      </div>
      {actions}
      <NierButton variant="quiet" aria-label="关闭" onClick={onClose}>×</NierButton>
    </div>
    <div className="picture-stage" ref={stage}
      onPointerDown={event => {
        if (event.button !== 0 || pointers.size >= 2 || (event.target as Element).closest('button, a')) return
        event.preventDefault()
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      {children(`translate(${view.x}px, ${view.y}px) scale(${view.scale})`)}
    </div>
  </dialog>, document.body)
}
