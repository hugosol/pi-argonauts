import { fromMarkdown, type Extension } from 'mdast-util-from-markdown'
import mermaid from 'mermaid'
import { useEffect, useMemo, useState } from 'react'
import type { Processor } from 'unified'
import { fenceBoundary } from './fenceBoundary'

// Micromark emits this token once for an opener and again only for a matching closer.
// An indented code block, or a shorter fence inside a longer example, is not a delimiter.
const fences: Extension = {
  enter: {
    codeFencedFence() {
      const code = this.stack.find(node => node.type === 'code')
      if (code?.type === 'code') code.data = code.data ? undefined : { hProperties: { 'data-unclosed': true } }
    },
  },
}

export function remarkFences(this: Processor) {
  const data = this.data() as { fromMarkdownExtensions?: Extension[] }
  const extensions = data.fromMarkdownExtensions ??= []
  extensions.push(fences)
}

type Image = { offset: number }
type Split = { offset: number; mermaid?: string }

function candidate(text: string, start: number): Split | undefined {
  if (!/^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:svg|html|json|mermaid)\b/im.test(text)) return
  const last = fromMarkdown(text, { mdastExtensions: [fences] }).children.at(-1)
  if (last?.type !== 'code' || !last.data?.hProperties?.['data-unclosed']) return
  const language = last.lang?.toLowerCase() ?? ''
  const opening = last.position!.start.offset!
  const newline = /\r\n?|\n/g
  newline.lastIndex = opening
  if (!newline.test(text)) return
  const body = text.slice(newline.lastIndex)
  const end = fenceBoundary(language, body)
  if (end === undefined || end >= body.trimEnd().length) return
  const offset = start + newline.lastIndex + end
  return language === 'mermaid' ? { offset, mermaid: body.slice(0, end) } : { offset }
}

// Native images divide one message into independently parsed Markdown fragments.
// Choose a single source offset for the whole message, never one per fragment.
function candidates(text: string, images?: readonly Image[]) {
  const choices: Split[] = []
  let start = 0
  for (let i = 0; i <= (images?.length ?? 0); i++) {
    const end = images?.[i]?.offset ?? text.length
    if (end > start) {
      const split = candidate(text.slice(start, end), start)
      if (split) {
        choices.push(split)
        if (!split.mermaid) break
      }
    }
    start = end
  }
  return choices
}

export function useFenceRecovery(text?: string, images?: readonly Image[]) {
  const choices = useMemo(() => text && /```|~~~/.test(text) ? candidates(text, images) : undefined, [text, images])
  const [result, setResult] = useState<{ choices: Split[]; offset: number | null }>()
  useEffect(() => {
    if (!choices?.[0]?.mermaid) return
    let active = true
    async function validate(options: Split[]) {
      for (const split of options) {
        const valid = !split.mermaid || await mermaid.parse(split.mermaid, { suppressErrors: true })
        if (!active) return
        if (valid) {
          setResult({ choices: options, offset: split.offset })
          return
        }
      }
      setResult({ choices: options, offset: null })
    }
    void validate(choices)
    return () => { active = false }
  }, [choices])
  if (!choices?.[0]?.mermaid) return choices?.[0]?.offset ?? null
  return result?.choices === choices ? result.offset : 'checking' as const
}
