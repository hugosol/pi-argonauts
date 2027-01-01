import { ArrowRight, CircleCheck, CircleHelp, CircleX, Lightbulb, Pin, Search, TriangleAlert } from 'lucide-react'
import type { ElementContent } from 'hast'
import type { Nodes, Root, Text } from 'mdast'
import type { Components } from 'react-markdown'
import './reader-semantics.css'

export function questionLabel(source: string): string | undefined {
  const marker = /^(?:#{1,6}\s+)?(❓\uFE0F?\s*)?(?:\*\*|__)?(Q\d+)(?:\*\*|__)?/.exec(source)
  if (!marker) return
  const [, sign, label] = marker
  const rest = source.slice(marker[0].length)
  if (sign && /^\.?\s+\S/.test(rest)) return label
  return /^(?:\s*[:：?？]|\s+[-–—]\s+)/.test(rest) ? label : undefined
}

const signals = {
  '❓': ['question', CircleHelp], '➡': ['arrow', ArrowRight],
  '✅': ['success', CircleCheck], '❌': ['error', CircleX],
  '⚠': ['warning', TriangleAlert], '💡': ['tip', Lightbulb],
  '📌': ['important', Pin], '🔍': ['inspect', Search],
} as const

// Each alternative has one capture. Avoid ordinary words, numbers, times and ratios like A/B.
const tokens = [
  ['url', /https?:\/\/[^\s<>"'，。！？、；：]+/],
  ['path', /(?:(?:[A-Za-z]:)?(?:[\w.@~-]*[\\/])+[\w.@-]+(?:\.[A-Za-z]\w*|(?=:\d))|[\w.@-]+\.[A-Za-z]\w*(?=:\d))(?::\d+(?::\d+|-\d+)?)?/],
  ['env', /\$?[A-Z][A-Z\d]*(?:_[A-Z\d]+)+/],
  ['hash', /(?=[a-fA-F]*\d)(?=\d*[a-fA-F])[a-fA-F\d]{7,40}/],
  ['key', /(?:(?:Ctrl|Alt|Shift|Cmd|Meta|Option|Win)\+)+(?:Enter|Esc(?:ape)?|Del(?:ete)?|Backspace|Tab|Space|Home|End|(?:Arrow)?(?:Up|Down|Left|Right)|PageUp|PageDown|F\d\d?|[\w+/\-])/],
] as const
const token = new RegExp(String.raw`(?<![\w.@#\\/-])(?:${tokens.map(([, pattern]) => `(${pattern.source})`).join('|')})(?![\w-])`, 'g')

function tokenKind(match: RegExpExecArray) {
  return tokens.find((_, index) => match[index + 1])![0]
}

// Only change the HTML projection. Keep the original mdast text, formatting and offsets for
// source copying and ReaderProse, even when an emoji and its bold question number are siblings.
type Lead = { first?: Text; marker?: string; badge?: Text; label?: string }

function projectText(node: Text, lead?: Lead) {
  const { value } = node
  let parts: ElementContent[] | undefined
  let end = 0
  function wrap(start: number, text: string, className: string, tagName = 'span') {
    parts ??= []
    if (start > end) parts.push({ type: 'text', value: value.slice(end, start) })
    parts.push({ type: 'element', tagName, properties: { className: [className] }, children: [{ type: 'text', value: text }] })
    end = start + text.length
  }
  if (lead?.first === node && lead.marker) {
    wrap(0, lead.marker, lead.label ? 'reader-question-prefix' : 'reader-symbol')
  }
  if (lead?.badge === node && lead.label) wrap(value.indexOf(lead.label), lead.label, 'reader-question-badge')

  token.lastIndex = end
  for (let match; (match = token.exec(value));) {
    const kind = tokenKind(match)
    wrap(match.index, match[0], `reader-token-${kind}`, kind === 'key' ? 'kbd' : 'span')
  }
  if (!parts) return
  if (end < value.length) parts.push({ type: 'text', value: value.slice(end) })
  node.data = { ...node.data, hName: 'span', hChildren: parts }
}

function initialText(node: Nodes | undefined): Text | undefined {
  if (node?.type === 'text') return node
  if (node?.type === 'strong' || node?.type === 'emphasis') return initialText(node.children[0])
}

function decorate(node: Nodes, assistant: boolean, inQuestion: boolean, label?: string, lead?: Lead) {
  if (node.type === 'text') return projectText(node, lead)
  if (node.type === 'inlineCode') {
    // A backticked reference is still a reference, but never colour pieces of code or commands.
    token.lastIndex = 0
    const match = token.exec(node.value)
    if (match?.[0] === node.value) node.data = { ...node.data, hProperties: { className: [`reader-token-${tokenKind(match)}`] } }
    return
  }
  if (!('children' in node) || node.type === 'link' || node.type === 'linkReference' || node.type === 'blockquote') return
  if (assistant && (node.type === 'paragraph' || label && node.type === 'heading')) {
    const first = initialText(node.children[0])
    const sign = first?.value.match(/^([❓➡✅❌⚠💡📌🔍])\uFE0F?/u)
    const next = node.children[1]
    const recommendation = !label && inQuestion && (sign?.[1] === '➡' || /^(?:推荐|建议)[:：]/.test(first?.value ?? '') ||
      /^(?:推荐|建议)$/.test(first?.value ?? '') && next?.type === 'text' && /^[:：]/.test(next.value))
    if (label || sign || recommendation) {
      const badge = label && !first?.value.includes(label) ? initialText(next) : first
      lead = { first, marker: sign?.[0], badge, label }
      const tone = label ? 'numbered' : recommendation ? 'recommendation' : signals[sign![1] as keyof typeof signals][0]
      node.data = { ...node.data, hProperties: { ...node.data?.hProperties, 'data-reader-signal': tone } }
    }
  }
  for (const child of node.children) decorate(child, assistant, inQuestion, undefined, lead)
}

type SemanticsOptions = { assistant: boolean; continuedQuestion?: boolean }

export function remarkReaderSemantics({ assistant, continuedQuestion = false }: SemanticsOptions) {
  return (tree: Root, file: { toString(): string }) => {
    const source = assistant ? file.toString() : ''
    let inQuestion = continuedQuestion
    for (const block of tree.children) {
      let label: string | undefined
      if (assistant && block.position && (block.type === 'paragraph' || block.type === 'heading')) {
        label = questionLabel(source.slice(block.position.start.offset, block.position.end.offset))
        if (label) inQuestion = true
      }
      if (block.type === 'thematicBreak') inQuestion = false
      decorate(block, assistant, inQuestion, label)
    }
  }
}

export const semanticComponents: Components = {
  span: ({ node, className, children, ...props }) => {
    if (className !== 'reader-symbol' || typeof children !== 'string') return <span {...props} className={className}>{children}</span>
    const [tone, Icon] = signals[children.replace('\uFE0F', '') as keyof typeof signals]
    return <span className={className} data-reader-symbol={tone}>
      <Icon aria-hidden="true" size="1em" strokeWidth={2} />
      <span className="reader-question-prefix">{children}</span>
    </span>
  },
}
