import { useState } from 'react'
import { ChevronDown, MapPin } from 'lucide-react'
import Markdown from 'react-markdown'
import { CopyButton } from '../agents/CopyButton'
import { NierButton } from '../app/NierButton'
import type { ConversationView, CurrentCompact, SessionConversation } from '../controllers/agentController'

const modes = { default: '默认', soft: 'Soft', snapcompact: 'SnapCompact' }

type Props = {
  compact: NonNullable<SessionConversation['compact']>
  loading: boolean
  changeView: (view: ConversationView) => void
  locate: () => void
}

export function ReaderCompact({ compact, loading, changeView, locate }: Props) {
  const { current, firstKeptMessageId, fallback } = compact
  if (fallback) return <div className="reader-compact-fallback" role="status">{fallback}</div>
  return <div className="reader-scope">
    <div role="group" aria-label="阅读范围" className="reader-views">
      <NierButton variant="quiet" disabled={loading} aria-pressed={!!current} onClick={() => !current && changeView('context')}>当前上下文</NierButton>
      <NierButton variant="quiet" disabled={loading} aria-pressed={!current} onClick={() => current && changeView('full')}>完整对话</NierButton>
    </div>
    {current ? <CompactInfo key={current.id} info={current} /> : firstKeptMessageId &&
      <NierButton className="reader-kept-jump" variant="quiet" disabled={loading} onClick={locate}>
        <MapPin size={15} aria-hidden="true" />定位保留起点
      </NierButton>}
  </div>
}

function CompactInfo({ info }: { info: CurrentCompact }) {
  const [expanded, setExpanded] = useState(false)
  const { mode, timestamp, tokensBefore, summary, characters, frames, truncated } = info
  return <section className="reader-compact-current" data-compact-id={info.id} aria-label="最近一次压缩">
    <div className="reader-compact-facts">
      {summary ? <NierButton variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        压缩摘要<ChevronDown size={16} aria-hidden="true" />
      </NierButton> : <strong>上下文已压缩</strong>}
      {mode && <span>{modes[mode]}</span>}
      {timestamp && <time dateTime={timestamp}>{new Date(timestamp).toLocaleString('zh-CN')}</time>}
      {tokensBefore !== undefined && <span>压缩前 {tokensBefore.toLocaleString('zh-CN')} token</span>}
      {characters !== undefined && <span>{characters.toLocaleString('zh-CN')} 字符</span>}
      {frames !== undefined && <span>{frames.toLocaleString('zh-CN')} 帧</span>}
      {truncated !== undefined && <span>截断 {truncated.toLocaleString('zh-CN')} 字符</span>}
      {expanded && summary && <CopyButton className="reader-copy" label="复制摘要" read={() => summary} />}
    </div>
    {expanded && summary && <div className="reader-compact-summary" tabIndex={0}>
      <Markdown disallowedElements={['img', 'a']} unwrapDisallowed>{summary}</Markdown>
    </div>}
  </section>
}
