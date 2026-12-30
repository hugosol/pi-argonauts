import { createContext, memo, useContext, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { NierButton } from '../app/NierButton'
import { HighlightedCode, type CodeRows } from '../docks/browser/CodePreview'
import { CopyButton } from './CopyButton'
import './reader-code.css'

const previewLines = 30

type Source = { language: string; content: string }

function lineCount(content: string) {
  let count = 1
  const newline = /\r\n?|\n/g
  while (newline.test(content)) count++
  return count
}

function change(line: string) {
  if (/^(?:\+\+\+|---)\s/.test(line)) return 'file'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'added'
  if (line.startsWith('-')) return 'removed'
}

// Prism splits multiline tokens into rows. Only use its classes and lengths;
// line breaks, indentation and the actual text always come from the source.
function tokens(line: string, row: NonNullable<CodeRows>[number] | undefined) {
  if (!row?.children) return line
  let offset = 0
  const spans = row.children.map((token, index) => {
    const start = offset
    offset += String(token.value ?? token.children?.[0].value ?? '').length
    if (start === offset || start >= line.length) return null
    const classes = token.properties?.className ?? row.properties?.className
    const text = line.slice(start, offset)
    return classes?.length ? <span key={index} className={classes.join(' ')}>{text}</span> : text
  })
  return <>{spans}{line.slice(offset)}</>
}

const CodeLines = memo(function CodeLines({ language, content, count, preview }: Source & { count: number; preview: boolean }) {
  const diff = /^(?:diff|patch)$/i.test(language)
  function renderLines(syntax: CodeRows) {
    const head: ReactNode[] = []
    const tail: ReactNode[] = []
    const newline = /\r\n?|\n/g
    const limit = preview ? previewLines : count
    let start = 0
    for (let i = 0; i < limit; i++) {
      const end = newline.exec(content)
      const line = content.slice(start, end?.index)
      const rows = i < previewLines ? head : tail
      rows.push(<span key={i} className="reader-code-line" data-change={diff ? change(line) : undefined}>
        {tokens(line, syntax?.[i])}{end?.[0]}
      </span>)
      start = newline.lastIndex
    }
    if (count <= previewLines) return head
    return <>{head}<span className="reader-code-fold"><span>{tail}</span></span></>
  }
  return <HighlightedCode language={language} content={content} renderLines={renderLines} />
})

export const CodeExpansion = createContext<{ id: string; blocks: Map<string, boolean> } | null>(null)

export function ReaderCode({ language, content, action, offset, expandedByDefault }: Source & {
  action?: ReactNode; offset?: number; expandedByDefault?: boolean
}) {
  const count = useMemo(() => lineCount(content), [content])
  const long = count > previewLines
  const saved = useContext(CodeExpansion)
  const key = saved && offset !== undefined ? `${saved.id}:${offset}` : undefined
  const initiallyOpen = expandedByDefault || !long
  const [open, setOpen] = useState(() => key ? saved?.blocks.get(key) : undefined)
  function disclose(next: boolean) {
    if (saved && key) {
      if (next === initiallyOpen) saved.blocks.delete(key)
      else saved.blocks.set(key, next)
    }
    setOpen(next)
  }
  const [wrap, setWrap] = useState(false)
  const expanded = open ?? initiallyOpen
  const id = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const label = expanded ? '折叠代码' : '展开代码'
  return <div className="console-block reader-code" data-kind="pre" data-wrap={wrap}
    data-view={expanded ? 'full' : long ? 'preview' : 'closed'}>
    <div className="console-block-bar">
      <span className="reader-code-language" title={language || 'text'}>{language || 'text'}</span>
      <span className="reader-code-count">{count} 行</span>
      <NierButton className="reader-code-toggle" variant="quiet" ref={toggle} aria-label={label} title={label}
        aria-expanded={expanded} aria-controls={id} onClick={() => disclose(!expanded)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d={expanded ? 'M4 2l4 4 4-4M4 14l4-4 4 4' : 'M4 6l4-4 4 4M4 10l4 4 4-4'} />
        </svg>
        <span>{expanded ? '折叠' : '展开'}</span>
      </NierButton>
      <NierButton className="reader-code-toggle" variant="quiet" aria-label="自动换行" title="自动换行" aria-pressed={wrap}
        aria-controls={id} onClick={() => setWrap(!wrap)}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 3h12M2 7h9.5a2.5 2.5 0 0 1 0 5H8m2-2-2 2 2 2M2 12h2" />
        </svg>
        <span>换行</span>
      </NierButton>
      {action}
      <CopyButton label="复制代码" read={() => content} />
    </div>
    <div className="reader-code-fold" id={id} inert={!long && !expanded}>
      <div>
        <pre tabIndex={wrap ? undefined : 0} style={{ '--digits': String(count).length } as React.CSSProperties}>
          <code><CodeLines language={language} content={content} count={count} preview={long && !expanded && open === undefined} /></code>
        </pre>
      </div>
    </div>
    {long && !expanded && <NierButton className="reader-code-more" variant="quiet" aria-controls={id}
      onClick={() => { toggle.current?.focus({ preventScroll: true }); disclose(true) }}>
      展开其余 {count - previewLines} 行
    </NierButton>}
  </div>
}
