import type { SessionMessage } from '../controllers/agentController'
import { ConsoleMarkdown } from './ConsoleMarkdown'
import { ConversationPicture } from './ConversationPicture'
import { LocalPicture } from './LocalPicture'

type Body = Pick<SessionMessage, 'role' | 'text' | 'images'> & { cwd?: string }

export function ConversationBody({ role, text, images, cwd }: Body) {
  const renderText = (value: string, key: number) => role === 'user'
    ? <p key={key} className="console-user-text">{value}</p>
    : <ConsoleMarkdown key={key} text={value} cwd={cwd} />
  if (!images?.length) return renderText(text, 0)
  const parts = []
  let start = 0
  for (const { offset, src } of images) {
    if (offset > start) parts.push(renderText(text.slice(start, offset), parts.length))
    parts.push(/^data:/i.test(src)
      ? <ConversationPicture key={parts.length} src={src} alt="会话图片" />
      : <LocalPicture key={parts.length} path={src} alt="会话图片" />)
    start = offset
  }
  if (start < text.length) parts.push(renderText(text.slice(start), parts.length))
  return parts
}
