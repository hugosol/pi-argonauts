import { createContext, memo, type ComponentType, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import mermaid from 'mermaid'
import remarkGfm from 'remark-gfm'
import { isEmbeddedImage } from '../controllers/agentController'
import { copy } from '../app/copy'
import { NierButton } from '../app/NierButton'
import { HighlightedCode } from '../docks/browser/CodePreview'
import { ConsolePreview } from './ConsolePreview'
import { ConversationPicture } from './ConversationPicture'
import { LocalPicture } from './LocalPicture'

const Source = createContext('')
const PictureDirectory = createContext<string | undefined>(undefined)

function CopyBlock({ label, read }: { label: string; read: () => string }) {
  const [result, setResult] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function onCopy() {
    try {
      await copy(read())
      setResult('已复制')
    } catch {
      setResult('复制失败')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setResult(''), 1800)
  }
  return <NierButton variant="quiet" className="console-block-copy" onClick={onCopy} aria-label={label}>
    <span role="status">{result || label}</span>
  </NierButton>
}

function Block({ node, children, code, language, action }: ExtraProps & {
  children: ReactNode; code?: string; language?: string; action?: ReactNode
}) {
  const source = useContext(Source)
  const start = node?.position?.start.offset
  const end = node?.position?.end.offset
  const outer = source && start !== undefined && end !== undefined
  if (!outer && code === undefined) return children
  return <div className="console-block" data-kind={node?.tagName}>
    <div className="console-block-bar">
      {code !== undefined && <span>{language || 'text'}</span>}
      {action}
      {outer && <CopyBlock label={code === undefined ? '复制 Markdown' : '复制代码'}
        read={() => code ?? source.slice(start, end)} />}
    </div>
    <Source value="">{children}</Source>
  </div>
}

function HtmlBlock({ node, language, content }: ExtraProps & { language: string; content: string }) {
  const [preview, setPreview] = useState(false)
  const toggle = <NierButton variant="quiet" onClick={() => setPreview(!preview)}>
    {preview ? '查看源码' : '预览'}
  </NierButton>
  return <Block node={node} code={content} language={language} action={toggle}>
    {preview ? <ConsolePreview language="html" content={content} /> : <HighlightedCode language={language} content={content} />}
  </Block>
}

type BlockNode = {
  type: string
  position?: NonNullable<ExtraProps['node']>['position']
  children?: BlockNode[]
  value?: string
}

// Convert only the image itself, never HTML attributes such as srcset or event handlers.
function htmlPictures(children: BlockNode[]) {
  for (const [index, node] of children.entries()) {
    if (node.children) htmlPictures(node.children)
    if (node.type !== 'html' || !node.value || !/^<img\s/i.test(node.value)) continue
    const template = document.createElement('template')
    template.innerHTML = node.value.trim()
    const images = [...template.content.children]
    if (template.content.textContent?.trim() || !images.every(element => element instanceof HTMLImageElement)) continue
    const graphics = images.map(image => ({
      type: 'image', url: image.getAttribute('src') ?? '', alt: image.alt, position: node.position,
    }))
    children.splice(index, 1, ...graphics)
  }
}

// CommonMark 把独立 SVG 解析为段落或 HTML 块，遇到空行还会拆块。只合并边界完整的顶层图形。
function standaloneMedia() {
  return ({ children }: { children: BlockNode[] }, file: { toString(): string }) => {
    const source = file.toString()
    let first = -1
    for (let index = 0; index < children.length; index++) {
      const { type, position } = children[index]
      if (!position || (type !== 'html' && type !== 'paragraph')) {
        first = -1
        continue
      }
      const block = source.slice(position.start.offset, position.end.offset).trim()
      if (/^<svg[\s>]/i.test(block)) first = index
      if (first < 0 || !/<\/svg\s*>/i.test(block)) continue
      if (/<\/svg\s*>$/i.test(block)) {
        const start = children[first].position!.start
        const value = source.slice(start.offset, position.end.offset).trim()
        const graphic = { type: 'code', lang: 'svg', value, position: { start, end: position.end } }
        children.splice(first, index - first + 1, graphic)
        index = first
      }
      first = -1
    }
    htmlPictures(children)
  }
}

function RemotePicture({ url, alt }: { url: URL; alt: string }) {
  const [state, setState] = useState<'blocked' | 'shown' | 'failed'>('blocked')
  if (state === 'shown') return <ConversationPicture remote src={url.href} alt={alt} onFailure={() => setState('failed')} />
  return <span className="console-picture-prompt">
    {alt}
    {state === 'failed' && <span role="status">图片加载失败</span>}
    <NierButton variant="quiet" title={url.href} onClick={event => {
      event.preventDefault()
      setState('shown')
    }}>{state === 'failed' ? '重新加载' : '加载图片'} · {url.host}</NierButton>
  </span>
}

function Mermaid({ content, children }: { content: string; children: ReactNode }) {
  const [svg, setSvg] = useState<string | null>()
  useEffect(() => {
    let active = true
    mermaid.render('diagram', content).then(
      result => { if (active) setSvg(result.svg) },
      () => { if (active) setSvg(null) },
    )
    return () => { active = false }
  }, [content])
  if (svg === undefined) return <p role="status">正在绘制 Mermaid 图…</p>
  if (svg === null) return <><p role="status">无法渲染 Mermaid 图，已显示源码。</p>{children}</>
  return <ConsolePreview language="mermaid" content={svg} />
}

function MarkdownPicture({ src, alt }: { src?: string | Blob; alt?: string }) {
  const cwd = useContext(PictureDirectory)
  const unavailable = alt || '图片不可用'
  if (!src || typeof src !== 'string') return unavailable
  if (/^data:/i.test(src)) return isEmbeddedImage(src)
    ? <ConversationPicture src={src} alt={alt || '内嵌图片'} /> : unavailable
  if (/^https?:\/\//i.test(src)) {
    const url = URL.parse(src)
    if (!url || url.origin === location.origin || url.username || url.password) return unavailable
    return <RemotePicture key={url.href} url={url} alt={alt || ''} />
  }
  // Markdown percent-encodes destinations. A file URI is decoded by the server instead.
  let path = src
  if (/^file:/i.test(src)) {
    const url = URL.parse(src)
    if (!url || url.host || /^\/{2}/.test(url.pathname)) return unavailable
  } else {
    try { path = decodeURIComponent(src) } catch { return unavailable }
    if (/^[\\/]{2}/.test(path) || (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path))) return unavailable
  }
  return <LocalPicture path={path} cwd={cwd} alt={alt || '会话图片'} />
}

const components: Components = {
  img: MarkdownPicture,
  h1: 'h3', h2: 'h3',
  a: ({ node, href, ...props }) => /^(?:https?:)?\/\//i.test(href ?? '')
    ? <a {...props} href={href} target="_blank" rel="noopener noreferrer" />
    : <a {...props} href={href} />,
  ul: ({ node, ...props }) => <Block node={node}><ul {...props} /></Block>,
  ol: ({ node, ...props }) => <Block node={node}><ol {...props} /></Block>,
  blockquote: ({ node, ...props }) => <Block node={node}><blockquote {...props} /></Block>,
  table: ({ node, ...props }) => <Block node={node}>
    <div className="console-table-scroll"><table {...props} /></div>
  </Block>,
  pre: ({ node, children }) => {
    const code = node?.children[0]
    if (code?.type !== 'element') return <pre>{children}</pre>
    const text = code.children[0]
    const language = String(code.properties.className ?? '').replace(/^language-/, '')
    const content = text?.type === 'text' ? text.value.replace(/\n$/, '') : ''
    const format = language.toLowerCase()
    if (format === 'html') return <HtmlBlock key={content} node={node} language={language} content={content} />
    if (format === 'svg') return <ConsolePreview language="svg" content={content} />
    const source = <Block node={node} code={content} language={language}>
      <HighlightedCode language={language} content={content} />
    </Block>
    return format === 'mermaid' ? <Mermaid key={content} content={content}>{source}</Mermaid> : source
  },
}

export type ProseRenderer = ComponentType<{ source: string; offset: number; separator?: boolean; children: ReactNode }>

type MarkdownProps = { text: string; cwd?: string; prose?: ProseRenderer; offset?: number }

export const ConsoleMarkdown = memo(function ConsoleMarkdown({ text, cwd, prose: Prose, offset = 0 }: MarkdownProps) {
  const id = useId()
  const renderers = useMemo(() => {
    if (!Prose) return components
    const Paragraph: Components['p'] = ({ node, ...props }) => {
      const source = useContext(Source)
      const tag = node!.tagName as 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      const Tag = tag === 'h1' || tag === 'h2' ? 'h3' : tag
      const content = <Tag {...props} />
      const start = node?.position?.start.offset
      if (!source || start === undefined) return content
      return <Prose source={source.slice(start, node?.position?.end.offset)} offset={offset + start}>{content}</Prose>
    }
    const Rule: Components['hr'] = ({ node, ...props }) => {
      const source = useContext(Source)
      const start = node?.position?.start.offset
      if (!source || start === undefined) return <hr {...props} />
      return <Prose separator source={source.slice(start, node?.position?.end.offset)} offset={offset + start}>
        <hr {...props} data-offset={offset + start} />
      </Prose>
    }
    return { ...components, hr: Rule, p: Paragraph, h1: Paragraph, h2: Paragraph, h3: Paragraph, h4: Paragraph, h5: Paragraph, h6: Paragraph }
  }, [Prose, offset])
  return <div className="console-markdown dock-syntax">
    <PictureDirectory value={cwd}>
      <Source value={text}>
        <Markdown skipHtml remarkPlugins={[remarkGfm, standaloneMedia]} components={renderers}
          urlTransform={(url, key, node) => key === 'src' && node.tagName === 'img' ? url : defaultUrlTransform(url)}
          remarkRehypeOptions={{ clobberPrefix: `${id}-`, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }}>
          {text}
        </Markdown>
      </Source>
    </PictureDirectory>
  </div>
})
