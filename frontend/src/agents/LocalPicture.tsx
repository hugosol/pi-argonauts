import { createContext, useContext } from 'react'
import { ConversationPicture } from './ConversationPicture'

// Manual refresh must reload even unchanged paths. SSE transcript updates leave images alone.
export const PictureRevision = createContext(0)

export function LocalPicture({ path, cwd, alt }: { path: string; cwd?: string; alt: string }) {
  const revision = useContext(PictureRevision)
  const query = new URLSearchParams({ src: path })
  if (cwd && !/^(?:[a-z]:[\\/]|\/|file:)/i.test(path)) query.set('cwd', cwd)
  if (revision) query.set('v', String(revision))
  const src = `/api/conversation-images?${query}`
  const filename = path.split(/[\\/]/).pop()
  return <ConversationPicture key={src} src={src} filename={filename} alt={alt} />
}
