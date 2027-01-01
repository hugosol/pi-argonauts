import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './context-meter.css'

export const exactTokens = (tokens?: number) => tokens === undefined ? '未知' : tokens.toLocaleString('zh-CN')
const compact = (tokens?: number) => tokens !== undefined && tokens >= 1000 ? `${Math.round(tokens / 100) / 10}K` : exactTokens(tokens)

type Props = {
  tokens?: number
  contextWindow?: number
  title: string
  hideLabel?: boolean
  placeholder?: string
  caption?: string
  status?: string
  warning?: string
  ticks?: ReactNode
  icon?: ReactNode
  children?: ReactNode
  onDetails?: () => void
}

export function ContextMeter({ tokens, contextWindow, title, hideLabel, placeholder, caption = '当前占用', status, warning, ticks, icon, children, onDetails }: Props) {
  const used = tokens !== undefined && contextWindow !== undefined ? tokens / contextWindow * 100 : undefined
  const counts = used === undefined && placeholder ? '' : `${compact(tokens)} / ${compact(contextWindow)}`
  const usage = counts ? `上下文 ${counts}` : '上下文'
  const percentage = used === undefined ? placeholder ?? '未知' : `${used.toFixed(1)}%`
  const [open, setOpen] = useState<'preview' | 'pinned'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const details = useRef<HTMLDivElement>(null)
  const id = useId()

  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current!
    const tooltip = details.current!
    function position() {
      const rect = button.getBoundingClientRect()
      const top = rect.bottom + tooltip.offsetHeight > window.innerHeight - 8 ? rect.top - tooltip.offsetHeight : rect.bottom
      tooltip.style.top = `${Math.max(8, top)}px`
      tooltip.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - tooltip.offsetWidth - 8))}px`
    }
    function outside(event: Event) {
      const target = event.target as Node
      if (!button.contains(target) && !tooltip.contains(target)) setOpen(undefined)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(undefined)
    }
    position()
    window.addEventListener('resize', position)
    document.addEventListener('scroll', outside, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', outside, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return <>
    <button type="button" className="context-meter" ref={trigger} aria-expanded={onDetails ? undefined : !!open}
      aria-haspopup={onDetails ? 'dialog' : undefined}
      aria-label={`${usage} ${percentage}${status ? ' ' + status : ''}`} aria-description={warning} aria-describedby={open ? id : undefined}
      onMouseEnter={onDetails ? undefined : () => setOpen(current => current ?? 'preview')}
      onMouseLeave={() => { if (open === 'preview' && document.activeElement !== trigger.current) setOpen(undefined) }}
      onFocus={onDetails ? undefined : () => setOpen(current => current ?? 'preview')} onBlur={() => setOpen(undefined)}
      onClick={onDetails ?? (() => setOpen(current => current === 'pinned' ? undefined : 'pinned'))}>
      {(!hideLabel || counts) && <span className="context-meter-usage">{hideLabel ? counts : usage}</span>}
      <span className="context-meter-track" aria-hidden="true">
        {used !== undefined && <span className="context-meter-fill" style={{ width: `${Math.min(used, 100)}%` }} />}
        {ticks}
      </span>
      <span className="context-meter-percent">{percentage}</span>
      {status && <span className="context-meter-status">{status}{icon}</span>}
    </button>
    {open && createPortal(<div ref={details} role="tooltip" aria-label="上下文详情" className="context-meter-details">
      <strong>{title}</strong>
      <dl id={id}>
        <dt>{caption}</dt><dd>{used === undefined && placeholder ? placeholder : `${exactTokens(tokens)} / ${exactTokens(contextWindow)}`}{warning && <div>{warning}</div>}</dd>
        {children}
      </dl>
    </div>, document.body)}
  </>
}
