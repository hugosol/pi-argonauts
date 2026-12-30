import { useEffect, useRef, useState } from 'react'
import { NierButton } from '../app/NierButton'
import { ZoomDialog } from './ZoomDialog'
import { mediaUrl } from '../security/media'

type Props = {
  src: string
  alt: string
  remote?: boolean
  filename?: string
  onFailure?: () => void
}

type Status = 'loading' | 'ready' | 'failed'

export function ConversationPicture(props: Props) {
  return <Picture key={props.src} {...props} />
}

function original(src: string, remote?: boolean, filename?: string) {
  return remote
    ? { href: src, target: '_blank', rel: 'noopener noreferrer' }
    : { href: src, download: filename || '' }
}

function FailedPicture({ alt, retry }: { alt: string; retry: () => void }) {
  return <span className="console-picture-prompt">
    <span role="status">{alt} 图片加载失败，文件可能已失效或无法读取。</span>
    <NierButton variant="quiet" onClick={event => {
      event.preventDefault()
      retry()
    }}>重新加载</NierButton>
  </span>
}

function Picture({ src: input, alt, filename, onFailure, remote }: Props) {
  const [status, setStatus] = useState<Status>('loading')
  const [preview, setPreview] = useState<HTMLImageElement | null>(null)
  const image = useRef<HTMLImageElement>(null)
  const local = input.startsWith('/api/conversation-images?')
  const [src, setSrc] = useState(local ? undefined : input)
  const failed = status === 'failed'
  useEffect(() => {
    if (!local || failed) return
    const controller = new AbortController()
    mediaUrl(input, controller.signal).then(url => {
      if (!controller.signal.aborted) setSrc(url)
    }, () => {
      if (!controller.signal.aborted) setStatus('failed')
    })
    return () => controller.abort()
  }, [local, input, failed])
  if (failed) return <FailedPicture alt={alt} retry={() => {
    if (local) setSrc(undefined)
    setStatus('loading')
  }} />
  if (!src) return <span className="picture-loading">正在加载图片…</span>

  function open(event: React.SyntheticEvent) {
    event.preventDefault()
    setPreview(image.current)
  }

  return <span className="console-picture-frame" aria-busy={status === 'loading'}>
    <img ref={image} className="console-picture" src={src} alt={alt || '图片'} loading="lazy" referrerPolicy="no-referrer"
      data-filename={filename} data-remote={remote || undefined} tabIndex={0} aria-haspopup="dialog" title="预览图片"
      onLoad={() => setStatus('ready')} onError={onFailure ?? (() => {
        setPreview(null)
        setStatus('failed')
      })}
      onClick={open} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') open(event) }} />
    {status === 'loading' ? <span className="picture-loading">正在加载图片…</span> :
      <span className="picture-actions">
        <NierButton aria-label="放大图片" aria-haspopup="dialog" onClick={open}>放大</NierButton>
        <NierButton aria-label={remote ? '打开原图' : '保存原图'} onClick={event => {
          // Markdown can wrap this picture in a link. Never follow the enclosing link or nest another one.
          event.preventDefault()
          const link = document.createElement('a')
          Object.assign(link, original(src, remote, filename))
          link.referrerPolicy = 'no-referrer'
          link.click()
        }}>{remote ? '打开' : '保存'}</NierButton>
      </span>}
    {preview && <PictureViewer opener={preview} onClose={() => setPreview(null)} />}
  </span>
}

function PictureViewer({ opener, onClose }: { opener: HTMLImageElement; onClose: () => void }) {
  // Take the rendered order, not the source URLs: duplicates count, and blocked remote images have no img.
  const [pictures] = useState(() => {
    const article = opener.closest('article, .console-message')
    return article ? Array.from(article.querySelectorAll<HTMLImageElement>('img.console-picture')) : [opener]
  })
  const [index, setIndex] = useState(() => pictures.indexOf(opener))
  const picture = pictures[index]
  const src = picture.getAttribute('src')!
  const remote = !!picture.dataset.remote
  return <ZoomDialog label="图片预览" onClose={onClose}
    gallery={pictures.length > 1 ? { index, count: pictures.length, onChange: setIndex } : undefined}
    actions={<a className="nier-button" {...original(src, remote, picture.dataset.filename)} referrerPolicy="no-referrer">
      {remote ? '打开原图' : '保存原图'}
    </a>}>
    {transform => <Slide key={index} src={src} alt={picture.alt} transform={transform} />}
  </ZoomDialog>
}

function Slide({ src, alt, transform }: { src: string; alt: string; transform: string }) {
  const [status, setStatus] = useState<Status>('loading')
  if (status === 'failed') return <FailedPicture alt={alt} retry={() => setStatus('loading')} />
  return <>
    {status === 'loading' && <span className="picture-loading">正在加载图片…</span>}
    <img src={src} alt={alt} referrerPolicy="no-referrer" draggable={false} style={{ transform }}
      onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />
  </>
}
