import { createContext, memo, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react'
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import mermaid from 'mermaid'
import remarkGfm from 'remark-gfm'
import { isEmbeddedImage } from '../controllers/agentController'
import { copy } from '../app/copy'
import { NierButton } from '../app/NierButton'
import { HighlightedCode } from '../docks/browser/CodePreview'
import { ConsolePreview } from './ConsolePreview'

const Source = createContext('')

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

function Block({ node, children, code, language }: ExtraProps & { children: ReactNode; code?: string; language?: string }) {
  const source = useContext(Source)
  const start = node?.position?.start.offset
  const end = node?.position?.end.offset
  const outer = source && start !== undefined && end !== undefined
  if (!outer && code === undefined) return children
  return <div className="console-block" data-kind={node?.tagName}>
    <div className="console-block-bar">
      {code !== undefined && <span>{language || 'text'}</span>}
      {outer && <CopyBlock label={code === undefined ? '复制 Markdown' : '复制代码'}
        read={() => code ?? source.slice(start, end)} />}
    </div>
    <Source value="">{children}</Source>
  </div>
}

// CommonMark 把独立 SVG 解析为段落或 HTML 块，遇到空行还会拆块。只合并边界完整的顶层图形。
function standaloneMedia() {
  type BlockNode = { type: string; position?: NonNullable<ExtraProps['node']>['position'] }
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
      if (first < 0 && type === 'html' && /^<img\s/i.test(block)) {
        const template = document.createElement('template')
        template.innerHTML = block
        const image = template.content.firstChild
        if (image instanceof HTMLImageElement && !image.nextSibling) {
          const url = image.getAttribute('src') ?? ''
          const graphic = { type: 'image', url, alt: image.alt, position }
          children[index] = graphic
        }
        continue
      }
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
  }
}

function RemotePicture({ url, alt }: { url: URL; alt: string }) {
  const [state, setState] = useState<'blocked' | 'shown' | 'failed'>('blocked')
  if (state === 'shown') return <img className="console-picture" src={url.href} alt={alt}
    referrerPolicy="no-referrer" onError={() => setState('failed')} />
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

const components: Components = {
  img: ({ src, alt }) => {
    if (typeof src !== 'string') return alt || null
    if (/^data:/i.test(src)) return <img className="console-picture" loading="lazy" src={src} alt={alt || '内嵌图片'} />
    const url = /^(?:https?:)?\/\//i.test(src) ? URL.parse(src, location.href) : null
    if (!url || url.origin === location.origin || url.username || url.password) return alt || '图片不可用'
    return <RemotePicture key={url.href} url={url} alt={alt || ''} />
  },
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
    if (format === 'html' || format === 'svg') return <ConsolePreview language={format} content={content} />
    const source = <Block node={node} code={content} language={language}>
      <HighlightedCode language={language} content={content} />
    </Block>
    return format === 'mermaid' ? <Mermaid key={content} content={content}>{source}</Mermaid> : source
  },
}

export const ConsoleMarkdown = memo(function ConsoleMarkdown({ text }: { text: string }) {
  const id = useId()
  return <div className="console-markdown dock-syntax">
    <Source value={text}>
      <Markdown skipHtml remarkPlugins={[remarkGfm, standaloneMedia]} components={components}
        urlTransform={(url, key, node) => key === 'src' && node.tagName === 'img' && isEmbeddedImage(url)
          ? url : defaultUrlTransform(url)}
        remarkRehypeOptions={{ clobberPrefix: `${id}-`, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }}>
        {text}
      </Markdown>
    </Source>
  </div>
})
