import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ConsoleContextInfo } from '../controllers/agentController'
import './console-context.css'

const compressionLabels = {
  background: '后台压缩中…',
  blocking: '压缩中，等待恢复生成…',
  failed: '压缩失败',
} satisfies Record<NonNullable<ConsoleContextInfo['compression']>, string>

const exact = (tokens?: number) => tokens === undefined ? '未知' : tokens.toLocaleString('zh-CN')
const compact = (tokens?: number) => tokens !== undefined && tokens >= 1000 ? `${Math.round(tokens / 100) / 10}K` : exact(tokens)

function contextUsage({ tokens, contextWindow, compaction }: ConsoleContextInfo) {
  const percent = (count?: number) => count !== undefined && contextWindow !== undefined ? count / contextWindow * 100 : undefined
  const blocking = compaction?.enabled && contextWindow !== undefined ? contextWindow - compaction.reserveTokens : undefined
  const background = blocking !== undefined && compaction?.backgroundTokens ? blocking - compaction.backgroundTokens : undefined
  const level = tokens === undefined || blocking === undefined ? 'muted'
    : tokens > blocking ? 'blocking' : background !== undefined && tokens > background ? 'background' : 'normal'
  return { level, percent, blocking, background, used: percent(tokens) }
}

export function ConsoleContextMeter({ info = {}, history = false }: { info?: ConsoleContextInfo; history?: boolean }) {
  const { tokens, contextWindow, compaction } = info
  const { level, percent, blocking, background, used } = contextUsage(info)
  const warning = level === 'blocking' ? '超过阻塞压缩阈值' : level === 'background' ? '超过后台压缩阈值' : undefined
  const enabled = !compaction ? '未知' : compaction.enabled ? '开启' : '关闭'
  const compression = !history && info.compression ? compressionLabels[info.compression] : undefined
  const status = compression ?? `自动压缩：${enabled}`
  const usage = `上下文 ${compact(tokens)} / ${compact(contextWindow)}`
  const percentage = used === undefined ? '未知' : `${used.toFixed(1)}%`
  const backgroundOff = compaction?.enabled === false || compaction?.backgroundTokens === 0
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

  function threshold(count?: number) {
    if (count !== undefined && count < 0) return '低于 0，窗口不足'
    const ratio = percent(count)
    return ratio === undefined ? '未知' : `${exact(count)} · ${ratio.toFixed(1)}%`
  }

  return <div className="console-context" data-level={level}
    onMouseEnter={() => setOpen(current => current ?? 'preview')}
    onMouseLeave={() => { if (open === 'preview' && document.activeElement !== trigger.current) setOpen(undefined) }}>
    <button type="button" className="console-context-meter" ref={trigger} aria-expanded={!!open}
      aria-label={`${usage} ${percentage} ${status}`} aria-description={warning} aria-describedby={open ? id : undefined}
      onFocus={() => setOpen(current => current ?? 'preview')} onBlur={() => setOpen(undefined)}
      onClick={() => setOpen(current => current === 'pinned' ? undefined : 'pinned')}>
      <span>{usage}</span>
      <span className="console-context-track" aria-hidden="true">
        {used !== undefined && <span className="console-context-fill" style={{ width: `${Math.min(used, 100)}%` }} />}
        {background !== undefined && background >= 0 && <span data-tick="background" style={{ left: `${percent(background)}%` }} />}
        {blocking !== undefined && blocking >= 0 && <span data-tick="blocking" style={{ left: `${percent(blocking)}%` }} />}
      </span>
      <span className="console-context-percent">{percentage}</span>
      <span className="console-context-status" data-compression={!history ? info.compression : undefined}>
        {status}
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="8" cy="8" r="6.5" /><path d="M8 7v5M8 4v1.5" />
        </svg>
      </span>
    </button>
    {open && createPortal(<div ref={details} role="tooltip" aria-label="上下文详情" className="console-context-details">
      <strong>{history ? '上下文与自动压缩 · 按当前模型配置估算' : '上下文与自动压缩'}</strong>
      <dl id={id}>
        <dt>当前占用</dt><dd>{exact(tokens)} / {exact(contextWindow)}{warning && <div>{warning}</div>}</dd>
        <dt>自动压缩</dt><dd>{enabled}</dd>
        <dt data-tick="background">后台压缩阈值</dt><dd>{backgroundOff ? '关闭' : threshold(background)}</dd>
        <dt data-tick="blocking">阻塞压缩阈值</dt><dd>{compaction?.enabled === false ? '关闭' : threshold(blocking)}</dd>
        <dt>预留 Token</dt><dd>{exact(compaction?.reserveTokens)}</dd>
        <dt>保留近期 Token</dt><dd>{exact(compaction?.keepRecentTokens)}</dd>
        <dt>距后台压缩阈值</dt><dd>{backgroundOff ? '不适用' : background === undefined || tokens === undefined ? '未知' : exact(Math.max(0, background - tokens))}</dd>
        {!history && <><dt>压缩状态</dt><dd>{compression ?? (compaction ? '未在压缩' : '未知')}</dd></>}
      </dl>
    </div>, document.body)}
  </div>
}
