import { useLayoutEffect, useRef, useState } from 'react'
import { NierButton } from '../app/NierButton'
import './conversation-picture.css'
import { createPortal } from 'react-dom'

type Props = {
  src: string
  alt: string
  remote?: boolean
  filename?: string
  onFailure?: () => void
}

export function ConversationPicture(props: Props) {
  return <Picture key={props.src} {...props} />
}

function Picture({ src, alt, filename, onFailure, remote }: Props) {
  const [mode, setMode] = useState<'inline' | 'preview' | 'failed'>('inline')
  if (mode === 'failed') return <span className="console-picture-prompt">
    <span role="status">{alt} 图片加载失败，文件可能已失效或无法读取。</span>
    <NierButton variant="quiet" onClick={event => {
      event.preventDefault()
      setMode('inline')
    }}>重新加载</NierButton>
  </span>
  const fail = onFailure ?? (() => setMode('failed'))
  return <>
    <img className="console-picture" src={src} alt={alt || '图片'} loading="lazy" referrerPolicy="no-referrer"
      tabIndex={0} aria-haspopup="dialog" title="预览图片" onError={fail}
      onClick={event => { event.preventDefault(); setMode('preview') }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        setMode('preview')
      }} />
    {mode === 'preview' && createPortal(
      <PictureViewer src={src} alt={alt || '图片'} filename={filename} remote={remote}
        onFailure={fail} onClose={() => setMode('inline')} />, document.body)}
  </>
}

const initialView = { x: 0, y: 0, scale: 1 }

function PictureViewer({ src, alt, filename, remote, onFailure, onClose }: Props & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(initialView)
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  function endDrag({ pointerId }: { pointerId: number }) {
    if (drag.current?.pointerId === pointerId) drag.current = null
  }

  function pan(dx: number, dy: number) {
    setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }

  function zoom(factor: number, x = 0, y = 0) {
    setView(current => {
      const scale = Math.max(0.25, Math.min(8, current.scale * factor))
      const ratio = scale / current.scale
      return { scale, x: x + (current.x - x) * ratio, y: y + (current.y - y) * ratio }
    })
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

  return <dialog ref={dialog} className="picture-viewer" aria-label="图片预览"
    onKeyDown={event => {
      if (event.key === 'Escape') event.stopPropagation()
      if (event.altKey || event.ctrlKey || event.metaKey) return
      switch (event.key) {
        case 'ArrowLeft': pan(-40, 0); break
        case 'ArrowRight': pan(40, 0); break
        case 'ArrowUp': pan(0, -40); break
        case 'ArrowDown': pan(0, 40); break
        default: return
      }
      event.preventDefault()
    }}
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }}>
    <div className="picture-controls">
      <NierButton aria-label="缩小" disabled={view.scale <= 0.25} onClick={() => zoom(0.8)}>−</NierButton>
      <output aria-label="缩放比例">{Math.round(view.scale * 100)}%</output>
      <NierButton aria-label="放大" disabled={view.scale >= 8} onClick={() => zoom(1.25)}>+</NierButton>
      <NierButton variant="quiet" disabled={view.x === 0 && view.y === 0 && view.scale === 1}
        onClick={() => setView(initialView)}>重置</NierButton>
      {remote
        ? <a className="nier-button" href={src} target="_blank" rel="noopener noreferrer">打开原图</a>
        : <a className="nier-button" href={src} referrerPolicy="no-referrer" download={filename || true}>保存原图</a>}
      <NierButton variant="quiet" aria-label="关闭" onClick={onClose}>×</NierButton>
    </div>
    <div className="picture-stage" ref={stage}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return
        event.preventDefault()
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={event => {
        const start = drag.current
        if (!start || start.pointerId !== event.pointerId) return
        pan(event.clientX - start.x, event.clientY - start.y)
        start.x = event.clientX
        start.y = event.clientY
      }}
      onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
      <img src={src} alt={alt} referrerPolicy="no-referrer" onError={onFailure} draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />
    </div>
  </dialog>
}
