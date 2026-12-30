import { generate, parse, walk } from 'css-tree'
import { apiFetch } from '../../security/client'
import { mediaUrl, objectUrl } from '../../security/media'

/** Resolve srcset candidates without treating the comma inside a data: URL as a separator. */
async function rewriteCandidates(value: string, resolve: (value: string) => Promise<string>) {
  const candidates: Promise<string>[] = []
  const token = /[^,\s]\S*/g
  for (let match; (match = token.exec(value));) {
    const src = match[0].replace(/,+$/, '')
    const start = token.lastIndex
    const comma = value.indexOf(',', start)
    if (src === match[0]) token.lastIndex = comma < 0 ? value.length : comma
    const descriptor = value.slice(start, token.lastIndex)
    candidates.push(resolve(src).then(url => url && url + descriptor))
  }
  return (await Promise.all(candidates)).filter(Boolean).join(', ')
}

/** The iframe has no access to the API. Only this parent-side loader resolves Dock references. */
export function rewriteReaderResources(doc: Document, documentUrl: string, prefix: string, signal: AbortSignal) {
  const media = new Map<string, Promise<string>>()
  const sheets = new Map<string, Promise<string>>()
  const imports = new Map<string, Set<string>>()

  // The same sheets can be linked independently and import each other. Never await a cycle.
  function dependsOn(path: string, parent: string, visited: Set<string>): boolean {
    if (path === parent) return true
    if (visited.has(path)) return false
    visited.add(path)
    const dependencies = imports.get(path)
    if (dependencies) {
      for (const child of dependencies) if (dependsOn(child, parent, visited)) return true
    }
    return false
  }

  const origin = new URL(documentUrl).origin

  async function resolve(raw: string, base: string, stylesheet = false, parent?: string): Promise<string> {
    const value = raw.trim()
    if (!value || value.startsWith('#') || /^data:/i.test(value)) return value
    const url = URL.parse(value, base)
    if (!url || url.origin !== origin || url.username || url.password || !url.pathname.startsWith(prefix)) return ''
    const path = url.pathname
    if (signal.aborted || /%2f|%5c/i.test(path)) return ''
    // The reader route is a file lookup. Query strings do not identify different resources.
    if (!stylesheet) {
      let asset = media.get(path)
      if (!asset) {
        asset = mediaUrl(path, signal).catch(() => '')
        media.set(path, asset)
      }
      const src = await asset
      return src && src + url.hash
    }
    const cached = sheets.get(path)
    if (parent) {
      if (cached && dependsOn(path, parent, new Set())) return ''
      imports.get(parent)!.add(path)
    }
    if (cached) return cached
    imports.set(path, new Set())
    const sheet = loadSheet(path, url.href)
    sheets.set(path, sheet)
    return sheet
  }

  async function loadSheet(path: string, base: string) {
    try {
      const response = await apiFetch(path, { signal })
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'text/css') return ''
      const text = await css(await response.text(), base, 'stylesheet', path)
      return objectUrl(new Blob([text], { type: 'text/css' }), signal)
    } catch {
      // One missing or invalid stylesheet must not prevent reading the document.
      return ''
    }
  }

  async function css(text: string, base: string, context: string, parent?: string) {
    if (!/\\|url\s*\(|image-set\s*\(|@import/i.test(text)) return text
    const tree = parse(text, { context, parseCustomProperty: true })
    const pending: Promise<void>[] = []
    walk(tree, function (node) {
      if (node.type !== 'Url' && node.type !== 'String') return
      const sheet = this.atrule?.name.toLowerCase() === 'import' && this.atrule.prelude?.type === 'AtrulePrelude' &&
        this.atrule.prelude.children.first === node
      if (node.type === 'String' && !sheet && !/^(?:-webkit-)?image-set$/i.test(this.function?.name ?? '')) return
      pending.push(resolve(node.value, base, sheet, parent).then(url => { node.value = url || 'data:,' }))
    })
    await Promise.all(pending)
    return generate(tree).replaceAll('<', '\\3c ')
  }

  const tasks: Promise<void>[] = []
  for (const element of doc.querySelectorAll('*')) {
    const tag = element.localName
    if (tag === 'style' && element.textContent) {
      tasks.push(css(element.textContent, documentUrl, 'stylesheet').then(text => { element.textContent = text }, () => element.remove()))
    }
    for (const attr of element.attributes) {
      const name = attr.name.toLowerCase()
      let result: Promise<string>
      if (name === 'style' || /^(?:fill|stroke|filter|clip-path|mask|cursor|marker-.+)$/.test(name) && /url\(/i.test(attr.value)) {
        result = css(attr.value, documentUrl, name === 'style' ? 'declarationList' : 'value')
      } else if (name === 'srcset' || name === 'imagesrcset') {
        result = rewriteCandidates(attr.value, value => resolve(value, documentUrl))
      } else if (name === 'href' || name === 'xlink:href') {
        if (tag === 'a' || tag === 'area') continue
        result = resolve(attr.value, documentUrl, tag === 'link')
      } else if (name === 'src' || name === 'poster' || name === 'background') {
        result = resolve(attr.value, documentUrl)
      } else continue
      tasks.push(result.then(value => {
        if (value) attr.value = value
        else element.removeAttributeNode(attr)
      }, () => { element.removeAttributeNode(attr) }))
    }
  }
  if (tasks.length) return Promise.all(tasks)
}
