import { createContext, lazy, memo, Suspense, type ComponentType, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkMath from 'remark-math'
import type { PluggableList } from 'unified'
import { CopyButton } from './CopyButton'
import { GraphicBlock } from './GraphicBlock'
import { ReaderCode } from './ReaderCode'
import { remarkReaderDirectives, directiveComponents } from './readerDirectives'
import { remarkReaderSemantics, semanticComponents } from './readerSemantics'
import remarkGfm from 'remark-gfm'
import { isEmbeddedImage } from '../controllers/agentController'
import { NierButton } from '../app/NierButton'
import { HighlightedCode } from '../docks/browser/CodePreview'
import { ConsolePreview, renderMermaid } from './ConsolePreview'
import { ConversationPicture } from './ConversationPicture'
import { LocalPicture } from './LocalPicture'

const Source = createContext('')
const PictureDirectory = createContext<string | undefined>(undefined)

const ReaderFormula = lazy(() => import('./ReaderFormula'))

function Formula({ node, content, display }: ExtraProps & { content: string; display: boolean }) {
  const source = useContext(Source).slice(node?.position?.start.offset, node?.position?.end.offset) || content
  return <Suspense fallback={source}><ReaderFormula formula={content} source={source} display={display} /></Suspense>
}

const ReaderTable: Components['table'] = ({ node, ...props }) => {
  const table = useRef<HTMLTableElement>(null)
  function tsv() {
    return Array.from(table.current!.rows, row => Array.from(row.cells, cell => {
      const value = (cell.innerText ?? cell.textContent ?? '').replace(/[\t\r\n]+/g, ' ').trim()
      // Spreadsheet paste must not execute formulas embedded in untrusted replies.
      return /^[=+@-]/.test(value) && !Number.isFinite(Number(value)) ? "'" + value : value
    }).join('\t')).join('\n')
  }
  return <Block node={node} action={<CopyButton label="复制 TSV" read={tsv} />}>
    <div className="console-table-scroll"><table {...props} ref={table} /></div>
  </Block>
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
      {outer && <CopyButton label={code === undefined ? '复制 Markdown' : '复制代码'}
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
function standaloneMedia(options?: { user: boolean; reader: boolean }) {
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
    if (options?.user) literalHtml(children)
    else htmlPictures(children)
    if (options?.reader) groupPictures(children)
  }
}

// User examples such as <img ...> are text, not permission to load an HTML fragment.
function literalHtml(nodes: BlockNode[]) {
  for (const node of nodes) {
    if (node.type === 'html') node.type = 'text'
    if (node.children) literalHtml(node.children)
  }
}

function groupPictures(nodes: BlockNode[]) {
  let previous: BlockNode | undefined
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.type === 'image') nodes[index] = { type: 'paragraph', position: node.position, children: [node] }
    const paragraph = nodes[index]
    if (paragraph.type !== 'paragraph' || !paragraph.children?.every(child =>
      child.type === 'image' || (child.type === 'text' && !child.value?.trim()))) {
      previous = undefined
      continue
    }
    // Whitespace between pictures separates gallery items, not lines of prose.
    if (paragraph.children.length > 1) paragraph.children = paragraph.children.filter(child => child.type === 'image')
    if (previous) {
      previous.children!.push(...paragraph.children)
      nodes.splice(index--, 1)
    } else previous = paragraph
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
  const id = useId()
  useEffect(() => {
    let active = true
    renderMermaid(id, content).then(
      result => { if (active) setSvg(result) },
      () => { if (active) setSvg(null) },
    )
    return () => { active = false }
  }, [content, id])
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

function readerBlocks(user: boolean, offset: number): Components {
  return {
    ...directiveComponents,
    ...semanticComponents,
    table: ReaderTable,
    code: ({ node, className, children, ...props }) => className?.includes('math-inline')
      ? <Formula node={node} content={String(children)} display={false} />
      : <code className={className} {...props}>{children}</code>,
    pre: ({ node, children }) => {
      const code = node?.children[0]
      if (code?.type !== 'element') return <pre>{children}</pre>
      const text = code.children[0]
      const content = text?.type === 'text' ? text.value.replace(/\n$/, '') : ''
      const classes = String(code.properties.className ?? '').split(/[ ,]+/)
      if (classes.includes('math-display')) return <Formula node={node} content={content} display />
      const language = classes[0].replace(/^language-/, '')
      const format = language.toLowerCase()
      if (!user && (format === 'svg' || format === 'mermaid' || format === 'html')) {
        return <GraphicBlock key={content} language={format} content={content} />
      }
      const start = node?.position?.start.offset
      return <ReaderCode language={language} content={content} offset={start === undefined ? undefined : offset + start} />
    },
  }
}

type MarkdownProps = { text: string; user?: boolean; cwd?: string; prose?: ProseRenderer; offset?: number }

export const ConsoleMarkdown = memo(function ConsoleMarkdown({ text, cwd, prose: Prose, offset = 0, user = false }: MarkdownProps) {
  const id = useId()
  const fragment = useRef<HTMLDivElement>(null)
  const [continuedQuestion, setContinuedQuestion] = useState(false)
  // Native pictures split Markdown trees, but a question can continue on the other side.
  useLayoutEffect(() => {
    if (!Prose || user || !offset) return
    let previous = fragment.current?.previousElementSibling
    while (previous) {
      const boundary = previous.querySelectorAll('[data-question], hr[data-offset]')
      if (boundary.length) {
        setContinuedQuestion(boundary[boundary.length - 1].hasAttribute('data-question'))
        return
      }
      previous = previous.previousElementSibling
    }
    setContinuedQuestion(false)
  }, [Prose, offset, user, text])
  const plugins = useMemo<PluggableList>(() => Prose
    ? [remarkGfm, remarkMath, [standaloneMedia, { user, reader: true }], remarkReaderDirectives,
      ...(user ? [remarkBreaks] : []),
      [remarkReaderSemantics, { assistant: !user, continuedQuestion }]]
    : [remarkGfm, standaloneMedia], [user, Prose, continuedQuestion])
  const renderers = useMemo(() => {
    if (!Prose) return components
    const Paragraph: Components['p'] = ({ node, ...props }) => {
      const source = useContext(Source)
      const Tag = node!.tagName as 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      const gallery = node!.children.filter(child => child.type === 'element' && child.tagName === 'img').length > 1 &&
        node!.children.every(child => child.type === 'text' ? !child.value.trim() : child.type === 'element' && child.tagName === 'img')
      const content = <Tag {...props} className={gallery ? 'reader-gallery' : props.className} />
      const start = node?.position?.start.offset
      if (user || !source || start === undefined) return content
      return <Prose source={source.slice(start, node?.position?.end.offset)} offset={offset + start}>{content}</Prose>
    }
    const Rule: Components['hr'] = ({ node, ...props }) => {
      const source = useContext(Source)
      const start = node?.position?.start.offset
      if (user || !source || start === undefined) return <hr {...props} />
      return <Prose separator source={source.slice(start, node?.position?.end.offset)} offset={offset + start}>
        <hr {...props} data-offset={offset + start} />
      </Prose>
    }
    return { ...components, ...readerBlocks(user, offset), hr: Rule, p: Paragraph, h1: Paragraph, h2: Paragraph, h3: Paragraph, h4: Paragraph, h5: Paragraph, h6: Paragraph }
  }, [Prose, offset, user])
  return <div ref={fragment} className="console-markdown dock-syntax">
    <PictureDirectory value={cwd}>
      <Source value={text}>
        <Markdown skipHtml remarkPlugins={plugins} components={renderers}
          urlTransform={(url, key, node) => key === 'src' && node.tagName === 'img' ? url : defaultUrlTransform(url)}
          remarkRehypeOptions={{ clobberPrefix: `${id}-`, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }}>
          {text}
        </Markdown>
      </Source>
    </PictureDirectory>
  </div>
})
