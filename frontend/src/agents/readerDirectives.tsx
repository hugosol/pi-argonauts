import { Children, isValidElement, useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Blockquote, ListItem, Root } from 'mdast'
import type { Extension as FromMarkdown } from 'mdast-util-from-markdown'
import type { Extension, State, Tokenizer } from 'micromark-util-types'
import type { Components, ExtraProps } from 'react-markdown'
import type { Processor } from 'unified'
import './reader-directives.css'

const callouts = { note: '说明', tip: '提示', important: '重要', warning: '警告', caution: '小心' }
const groups: Record<string, string> = { tabs: 'tab', columns: 'column', cards: 'card' }
const items = Object.values(groups)
const kinds = [...Object.keys(callouts), ...Object.keys(groups), ...items, 'details', 'steps', 'stats', 'tree']
const fencePattern = /^(:{3,})(?:([a-z][\w-]*)(?:[ \t]+(.*))?)?$/i

declare module 'micromark-util-types' {
  interface TokenTypeMap { readerFence: 'readerFence' }
}

declare module 'mdast' {
  interface ParagraphData { readerFence?: string }
}

// A flow construct interrupts paragraphs, tables and lazy list continuations, but never
// enters a code fence. Keep each delimiter as literal prose until both ends match.
const tokenize: Tokenizer = function (effects, ok, nok) {
  let width = 0
  const scan: State = code => {
    if (!width) effects.enter('readerFence')
    if (code === 58) width++
    else if (width < 3) return nok(code)
    // Micromark uses -5..-3 for line endings and null for EOF.
    if (code === null || code <= -3) {
      const token = effects.exit('readerFence')
      return fencePattern.test(this.sliceSerialize(token).trimEnd()) ? ok(code) : nok(code)
    }
    effects.consume(code)
    return scan
  }
  return scan
}

const fromMarkdown: FromMarkdown = {
  enter: {
    readerFence(token) {
      const value = this.sliceSerialize(token)
      this.enter({ type: 'paragraph', children: [{ type: 'text', value }], data: { readerFence: value } }, token)
    },
  },
  exit: { readerFence(token) { this.exit(token) } },
}

type Blocks = Blockquote['children']
type Frame = { kind: string; title: string; width: number; index: number; children: Blocks }

function directive(kind: string, title: string) {
  return { hName: 'div', hProperties: { 'data-reader-directive': kind, 'data-reader-title': title } }
}

function valid(frame: Frame, parent?: Frame) {
  if (!kinds.includes(frame.kind)) return false
  const item = groups[frame.kind]
  if (item) return frame.children.length > 0 && frame.children.every(child =>
    child.type === 'blockquote' && child.data?.hProperties?.['data-reader-directive'] === item)
  return !items.includes(frame.kind) || groups[parent?.kind ?? ''] === frame.kind
}

function callout(quote: Blockquote, source: string) {
  const paragraph = quote.children[0]
  if (paragraph?.type !== 'paragraph') return
  const text = paragraph.children[0]
  if (text?.type !== 'text') return
  const start = text.position?.start.offset
  if (start === undefined || !source.startsWith('[!', start)) return
  const marker = /^\[!(note|tip|important|warning|caution)\](?:[ \t]*(?:\r\n?|\n)|[ \t]+|$)/i.exec(text.value)
  if (!marker) return
  quote.data = directive(marker[1].toLowerCase(), '')
  text.value = text.value.slice(marker[0].length)
  if (!text.value) {
    paragraph.children.shift()
    if (paragraph.children[0]?.type === 'break') paragraph.children.shift()
  } else if (text.position) {
    // A soft line break is inside the same text node; its source includes the quote prefix.
    const nextLine = /[\r\n]$/.test(marker[0])
    const lineStart = start + marker[0].length
    let offset = lineStart
    if (nextLine) while (/[> \t]/.test(source.charAt(offset))) offset++
    text.position.start = {
      offset, line: text.position.start.line + Number(nextLine),
      column: nextLine ? offset - lineStart + 1 : text.position.start.column + marker[0].length,
    }
  }
  if (!paragraph.children.length) quote.children.shift()
  else if (paragraph.position && paragraph.children[0].position) paragraph.position.start = paragraph.children[0].position.start
}

// Plain line-based steps and metrics also occur without Markdown list markers.
// Leave rich Markdown (especially code, links and lists) in the original tree.
function formatLines({ children, kind }: Frame, source: string) {
  if (kind !== 'steps' && kind !== 'stats' && kind !== 'tree') return children
  const items: ListItem[] = []
  for (const block of children) {
    if (block.type !== 'paragraph' || block.children.length !== 1 || !block.position) return children
    const text = block.children[0]
    const { start, end } = block.position
    if (text.type !== 'text' || start.offset === undefined) return children
    const raw = source.slice(start.offset, end.offset)
    if (kind === 'tree') {
      // The Markdown-to-HTML text handler strips indentation after soft breaks.
      block.data = { hChildren: [{ type: 'text', value: raw }] }
      continue
    }
    if (raw !== text.value) return children
    let line = start.line
    for (const match of raw.matchAll(/[^\r\n]+/g)) {
      const value = match[0]
      const offset = start.offset + match.index
      const column = match.index === 0 ? start.column : 1
      const position = { start: { line, column, offset }, end: { line, column: column + value.length, offset: offset + value.length } }
      items.push({ type: 'listItem', position, children: [
        { type: 'paragraph', position, children: [{ type: 'text', value, position }] },
      ] })
      line++
    }
  }
  if (!items.length) return children
  const position = { start: items[0].position!.start, end: items[items.length - 1].position!.end }
  return [{ type: 'list' as const, ordered: kind === 'steps', children: items, position }]
}

function group(parent: Root | Blockquote | ListItem, source: string) {
  const nodes = parent.children as Blocks
  let result: Blocks | undefined
  const stack: Frame[] = []
  for (const [index, node] of nodes.entries()) {
    if (node.type === 'list') for (const item of node.children) group(item, source)
    if (node.type === 'blockquote') {
      group(node, source)
      callout(node, source)
    }
    const marker = node.type === 'paragraph' && node.data?.readerFence
    if (!marker) {
      (stack.at(-1)?.children ?? result)?.push(node)
      continue
    }
    result ??= nodes.slice(0, index)
    const [, colons, kind, title = ''] = fencePattern.exec(marker.trimEnd())!
    if (kind) {
      stack.push({ kind: kind.toLowerCase(), title, width: colons.length, index, children: [] })
      continue
    }
    const frame = stack.pop()
    const outer = stack.at(-1)
    const output = outer?.children ?? result
    if (!frame || frame.width !== colons.length || !valid(frame, outer)) {
      for (let i = frame?.index ?? index; i <= index; i++) output.push(nodes[i])
      continue
    }
    output.push({
      type: 'blockquote', data: directive(frame.kind, frame.title), children: formatLines(frame, source),
      position: { start: nodes[frame.index].position!.start, end: node.position!.end },
    })
  }
  if (!result) return
  if (stack.length) for (let i = stack[0].index; i < nodes.length; i++) result.push(nodes[i])
  parent.children = result
}

export function remarkReaderDirectives(this: Processor) {
  const data = this.data() as { micromarkExtensions?: Extension[]; fromMarkdownExtensions?: FromMarkdown[] }
  const syntax = data.micromarkExtensions ??= []
  const compiler = data.fromMarkdownExtensions ??= []
  syntax.push({ flow: { 58: { name: 'readerFence', tokenize } } })
  compiler.push(fromMarkdown)
  return (tree: Root, file: { toString(): string }) => group(tree, file.toString())
}

function Tabs({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const [selected, select] = useState(0)
  const tabs = Children.toArray(children).filter(child => isValidElement<ExtraProps & { children?: ReactNode }>(child))
  const active = Math.min(selected, tabs.length - 1)
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      default: return
    }
    event.preventDefault()
    select(next)
    event.currentTarget.ownerDocument.getElementById(`${id}-tab-${next}`)?.focus()
  }
  return <div className="reader-tabs">
    {title && <div className="reader-directive-title">{title}</div>}
    <div role="tablist" aria-label={title || '标签页'}>
      {tabs.map(({ props }, index) => <button type="button" role="tab" key={index} id={`${id}-tab-${index}`}
        aria-selected={index === active} aria-controls={`${id}-panel-${index}`} tabIndex={index === active ? 0 : -1}
        onClick={() => select(index)} onKeyDown={event => navigate(event, index)}>
        {String(props.node?.properties['data-reader-title'] || `标签 ${index + 1}`)}
      </button>)}
    </div>
    {tabs.map(({ props }, index) => <div role="tabpanel" key={index} id={`${id}-panel-${index}`}
      aria-labelledby={`${id}-tab-${index}`} tabIndex={0} hidden={index !== active}>{props.children}</div>)}
  </div>
}

export const directiveComponents: Components = {
  div({ node, children, ...props }) {
    const kind = node?.properties['data-reader-directive']
    if (typeof kind !== 'string' || !kinds.includes(kind)) return <div {...props}>{children}</div>
    const title = String(node?.properties['data-reader-title'] ?? '')
    if (Object.hasOwn(callouts, kind)) {
      const label = title || callouts[kind as keyof typeof callouts]
      return <aside className="reader-callout" data-kind={kind} aria-label={label}>
        <div className="reader-directive-title">{label}</div>{children}
      </aside>
    }
    if (kind === 'details') return <details className="reader-details"><summary>{title || '详情'}</summary>{children}</details>
    if (kind === 'tabs') return <Tabs title={title}>{children}</Tabs>
    return <div className={`reader-${kind}`}>
      {title && <div className="reader-directive-title">{title}</div>}{children}
    </div>
  },
}
