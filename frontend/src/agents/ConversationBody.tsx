import type { SessionMessage } from '../controllers/agentController'
import { ConsoleMarkdown, type ProseRenderer } from './ConsoleMarkdown'
import { ConversationPicture } from './ConversationPicture'
import { LocalPicture } from './LocalPicture'
import { useFenceRecovery } from './fenceRecovery'

type Body = Pick<SessionMessage, 'role' | 'text' | 'images'> & { cwd?: string; prose?: ProseRenderer; raw?: boolean }

export function ConversationBody({ role, text, images, cwd, prose, raw }: Body) {
  const split = useFenceRecovery(!raw && role === 'assistant' && images?.length ? text : undefined, images)
  function renderText(value: string, offset: number) {
    if (raw) return <pre key={offset} className="reader-source">{value}</pre>
    if (!prose && role === 'user') return <p key={offset} className="console-user-text">{value}</p>
    return <ConsoleMarkdown key={offset} text={value} cwd={cwd} prose={prose} offset={offset}
      user={role === 'user'} split={images?.length ? split : undefined} />
  }
  if (!images?.length) return renderText(text, 0)
  const parts = []
  let start = 0
  for (let i = 0; i < images.length;) {
    const { offset } = images[i]
    if (offset > start) parts.push(renderText(text.slice(start, offset), start))
    const group = []
    do {
      const { src } = images[i]
      group.push(/^data:/i.test(src)
        ? <ConversationPicture key={`image-${i}`} src={src} alt="会话图片" />
        : <LocalPicture key={`image-${i}`} path={src} alt="会话图片" />)
      i++
    } while (prose && images[i]?.offset === offset)
    parts.push(group.length > 1 ? <div className="reader-gallery" key={`gallery-${offset}`}>{group}</div> : group[0])
    start = offset
  }
  if (start < text.length) parts.push(renderText(text.slice(start), start))
  return parts
}
