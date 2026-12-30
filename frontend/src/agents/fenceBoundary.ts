import { questionLabel } from './readerSemantics'

// Scan the original text. A DOM tree can imply missing end tags and loses source offsets.
function markupBoundary(root: 'svg' | 'html', content: string): number | undefined {
  const declaration = /<!--.*?-->|<\?xml\b.*?\?>|<!doctype\s+[^<>]*>|<!\[CDATA\[.*?\]\]>/isy
  const tag = /<\/([a-z][\w:.-]*)\s*>|<([a-z][\w:.-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/iy
  let depth = 0
  let offset = 0
  while (offset < content.length) {
    const start = content.indexOf('<', offset)
    if (start < 0 || (!depth && content.slice(offset, start).trim())) return
    declaration.lastIndex = start
    if (declaration.test(content)) {
      offset = declaration.lastIndex
      continue
    }
    tag.lastIndex = start
    const match = tag.exec(content)
    if (!match) return
    offset = tag.lastIndex
    const [, closing, opening] = match
    const name = (closing || opening).toLowerCase()
    if (!depth && (closing || name !== root)) return
    if (name === root) {
      if (closing) {
        if (--depth === 0) return offset
      } else if (!match[0].endsWith('/>')) depth++
      else if (!depth) return
    } else if (opening && /^(script|style|title|textarea|iframe|xmp|noembed|noframes)$/.test(name)) {
      if (root === 'svg' && match[0].endsWith('/>')) continue
      const end = new RegExp(`</${name}\\s*>`, 'ig')
      end.lastIndex = offset
      if (!end.test(content)) return
      offset = end.lastIndex
    }
  }
}

function jsonBoundary(content: string): number | undefined {
  if (!/^\s*[[{]/.test(content)) return
  let depth = 0
  let quoted = false
  for (let i = 0; i < content.length; i++) {
    const char = content[i]
    if (char === '"') quoted = !quoted
    else if (quoted) {
      if (char === '\\') i++
    } else if (char === '{' || char === '[') depth++
    else if ((char === '}' || char === ']') && --depth === 0) {
      try {
        JSON.parse(content.slice(0, i + 1))
        return i + 1
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        return
      }
    }
  }
}

function proseStart(line: string) {
  return /^#{1,6}[ \t]+\S/.test(line) || Boolean(questionLabel(line))
}

function mermaidBoundary(content: string): number | undefined {
  let candidate: number | undefined
  const paragraphs = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n?|\n) {0,3}(\S[^\r\n]*)/g
  for (const match of content.matchAll(paragraphs)) {
    const line = match[1]
    if (!proseStart(line)) continue
    if (candidate !== undefined) return
    candidate = match.index
  }
  return content.slice(0, candidate).trimEnd().length
}

export function fenceBoundary(language: string, content: string): number | undefined {
  if (language === 'svg' || language === 'html') return markupBoundary(language, content)
  if (language === 'json') {
    const end = jsonBoundary(content)
    if (end === undefined || end === content.trimEnd().length) return end
    const tail = content.slice(end)
    if (/^[ \t]*(?:\r\n?|\n)[ \t]*(?:\r\n?|\n)/.test(tail) && proseStart(tail.trimStart())) return end
  }
  if (language === 'mermaid') return mermaidBoundary(content)
}
