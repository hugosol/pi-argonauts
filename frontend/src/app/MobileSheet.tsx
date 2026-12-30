import { useEffectEvent, useLayoutEffect, useRef, type ReactNode } from 'react'
import { NierButton } from './NierButton'
import { useBooleanPreference } from './useBooleanPreference'
import { useMobileBack } from './useMobileBack'
import './mobile-sheet.css'

type Props = {
  title: string
  onClose: () => void
  children: ReactNode
  storageKey?: string
  toolbar?: ReactNode
  id?: string
  className?: string
  initialFocus?: string
}

function SheetGrip({ storageKey, onClose }: { storageKey: string; onClose: () => void }) {
  const [expanded, resize] = useBooleanPreference(storageKey)
  const drag = useRef<{ y: number; height: number } | null>(null)
  return <NierButton variant="quiet" className="mobile-sheet-grip"
    aria-label={expanded ? '切换至半屏' : '展开至全屏'} aria-expanded={expanded}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { y: event.clientY, height: event.currentTarget.closest('dialog')!.clientHeight }
    }}
    onPointerMove={event => {
      if (!event.isPrimary || !drag.current) return
      const height = drag.current.height + drag.current.y - event.clientY
      event.currentTarget.closest('dialog')!.style.setProperty('--drag-height', `${height}px`)
    }}
    onPointerCancel={event => {
      drag.current = null
      event.currentTarget.closest('dialog')!.style.removeProperty('--drag-height')
    }}
    onPointerUp={event => {
      if (!event.isPrimary || !drag.current) return
      event.currentTarget.closest('dialog')!.style.removeProperty('--drag-height')
      const distance = drag.current.y - event.clientY
      if (Math.abs(distance) < 40) return
      drag.current = null
      if (distance < 0 && !expanded) onClose()
      else resize(distance > 0)
    }}
    onClick={event => {
      // Pointer taps and keyboard activation toggle; a drag already chose its height.
      if (!event.detail || drag.current) resize(!expanded)
      drag.current = null
    }}>{expanded ? '半屏' : '全屏'}</NierButton>
}

export function MobileSheet({ title, onClose, storageKey, children, toolbar, id, className, initialFocus }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const dismiss = useEffectEvent(onClose)
  useMobileBack(true, onClose)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    // Hidden panels stay mounted. A hidden top-layer dialog must release the page.
    const observer = new ResizeObserver(([entry]) => { if (!entry.contentRect.height) dismiss() })
    observer.observe(element)
    return () => {
      observer.disconnect()
      element.close()
    }
  }, [])
  useLayoutEffect(() => {
    const selected = dialog.current!.querySelector<HTMLElement>(initialFocus ??
      '.mobile-sheet-body :is([aria-current="page"], [aria-current="true"], [aria-pressed="true"], [aria-selected="true"])')
    selected?.focus({ preventScroll: true })
    selected?.scrollIntoView?.({ block: 'nearest' })
  }, [title, initialFocus])

  return <dialog id={id} ref={dialog} className={className ? `mobile-sheet ${className}` : 'mobile-sheet'}
    aria-label={title} data-resizable={storageKey ? true : undefined}
    onCancel={event => { event.preventDefault(); onClose() }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="mobile-sheet-content">
      <div className="mobile-sheet-bar">
        {toolbar ?? <h2>{title}</h2>}
        {storageKey && <SheetGrip key={storageKey} storageKey={storageKey} onClose={onClose} />}
        <NierButton variant="quiet" aria-label={`关闭${title}`} onClick={onClose}>关闭</NierButton>
      </div>
      <div className="mobile-sheet-body">{children}</div>
    </div>
  </dialog>
}
