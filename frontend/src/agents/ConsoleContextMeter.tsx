import type { ConsoleContextInfo } from '../controllers/agentController'
import { ContextMeter, exactTokens } from './ContextMeter'
import './console-context.css'

const compressionLabels = {
  background: '后台压缩中…',
  blocking: '压缩中，等待恢复生成…',
  failed: '压缩失败',
} satisfies Record<NonNullable<ConsoleContextInfo['compression']>, string>

export function ConsoleContextMeter({ info = {}, history = false }: { info?: ConsoleContextInfo; history?: boolean }) {
  const { tokens, contextWindow, compaction } = info
  const percent = (count?: number) => count !== undefined && contextWindow !== undefined ? count / contextWindow * 100 : undefined
  const blocking = compaction?.enabled && contextWindow !== undefined ? contextWindow - compaction.reserveTokens : undefined
  const background = blocking !== undefined && compaction?.backgroundTokens ? blocking - compaction.backgroundTokens : undefined
  const level = tokens === undefined || blocking === undefined ? 'muted'
    : tokens > blocking ? 'blocking' : background !== undefined && tokens > background ? 'background' : 'normal'
  const warning = level === 'blocking' ? '超过阻塞压缩阈值' : level === 'background' ? '超过后台压缩阈值' : undefined
  const enabled = !compaction ? '未知' : compaction.enabled ? '开启' : '关闭'
  const compression = !history && info.compression ? compressionLabels[info.compression] : undefined
  const backgroundOff = compaction?.enabled === false || compaction?.backgroundTokens === 0

  function threshold(count?: number) {
    if (count !== undefined && count < 0) return '低于 0，窗口不足'
    const ratio = percent(count)
    return ratio === undefined ? '未知' : `${exactTokens(count)} · ${ratio.toFixed(1)}%`
  }

  return <div className="console-context" data-level={level} data-compression={!history ? info.compression : undefined}>
    <ContextMeter tokens={tokens} contextWindow={contextWindow} warning={warning}
      title={history ? '上下文与自动压缩 · 按当前模型配置估算' : '上下文与自动压缩'}
      status={compression ?? `自动压缩：${enabled}`}
      icon={<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
        <circle cx="8" cy="8" r="6.5" /><path d="M8 7v5M8 4v1.5" />
      </svg>}
      ticks={<>
        {background !== undefined && background >= 0 && <span data-tick="background" style={{ left: `${percent(background)}%` }} />}
        {blocking !== undefined && blocking >= 0 && <span data-tick="blocking" style={{ left: `${percent(blocking)}%` }} />}
      </>}>
      <dt>自动压缩</dt><dd>{enabled}</dd>
      <dt data-tick="background">后台压缩阈值</dt><dd>{backgroundOff ? '关闭' : threshold(background)}</dd>
      <dt data-tick="blocking">阻塞压缩阈值</dt><dd>{compaction?.enabled === false ? '关闭' : threshold(blocking)}</dd>
      <dt>预留 Token</dt><dd>{exactTokens(compaction?.reserveTokens)}</dd>
      <dt>保留近期 Token</dt><dd>{exactTokens(compaction?.keepRecentTokens)}</dd>
      <dt>距后台压缩阈值</dt><dd>{backgroundOff ? '不适用' : background === undefined || tokens === undefined ? '未知' : exactTokens(Math.max(0, background - tokens))}</dd>
      {!history && <><dt>压缩状态</dt><dd>{compression ?? (compaction ? '未在压缩' : '未知')}</dd></>}
    </ContextMeter>
  </div>
}
