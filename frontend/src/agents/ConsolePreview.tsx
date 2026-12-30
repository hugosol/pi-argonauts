import mermaid from 'mermaid'
import './console-preview.css'

const previewTitles = { html: 'HTML 预览', svg: 'SVG 预览', mermaid: 'Mermaid 预览' }
type Language = keyof typeof previewTitles
const svgNamespace = 'http://www.w3.org/2000/svg'
const fontFamily = 'Segoe UI, Microsoft YaHei UI, PingFang SC, sans-serif'

// 每次绘制单独传入主题，不改变其他图或页面的全局 Mermaid 配置。
const diagramOptions = {
  config: {
    theme: 'base', securityLevel: 'strict', linkSchemes: [], fontFamily, fontSize: 16,
    themeVariables: {
      fontFamily, fontSize: '16px', background: '#faf9f3', textColor: '#35342f',
      primaryColor: '#e0ede7', primaryBorderColor: '#31766e', primaryTextColor: '#23453e',
      secondaryColor: '#f6ead2', secondaryBorderColor: '#996f2c', secondaryTextColor: '#674618',
      tertiaryColor: '#e4edf2', tertiaryBorderColor: '#46798e', tertiaryTextColor: '#264e63',
      lineColor: '#536661', arrowheadColor: '#536661', edgeLabelBackground: '#faf9f3',
      clusterBkg: '#f3f0e6', clusterBorder: '#ada792', titleColor: '#35342f',
      actorBkg: '#e0ede7', actorBorder: '#31766e', actorTextColor: '#23453e', actorLineColor: '#858578',
      signalColor: '#536661', signalTextColor: '#35342f', activationBkgColor: '#e4edf2',
      activationBorderColor: '#46798e', noteBkgColor: '#f6ead2', noteTextColor: '#674618', noteBorderColor: '#996f2c',
      classText: '#23453e', labelColor: '#35342f', compositeBackground: '#f3f0e6', compositeBorder: '#ada792',
    },
  },
} as const

export async function renderMermaid(id: string, content: string) {
  const { svg } = await mermaid.render(id, content, diagramOptions)
  return svg
}

const staticElements = new Set(`
  a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn
  div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i ins kbd li main mark menu
  meter nav ol p pre progress q rp rt ruby s samp section small span strong style sub summary sup table
  tbody td tfoot th thead time tr u ul var wbr
  svg g defs desc title path circle ellipse line polygon polyline rect text textPath tspan clipPath mask
  marker pattern linearGradient radialGradient stop symbol use
`.trim().split(/\s+/))

const policy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

// CSP 阻止加载，但浏览器仍可能尝试发起 CSS 请求。保留图形内部的片段引用。
const resource = /\\|@import|(?:image-set|image|src)\s*\(|url\s*\((?!\s*['"]?#[\w.:-]+['"]?\s*\))/i

function removeResources(style: CSSStyleDeclaration) {
  for (let i = style.length - 1; i >= 0; i--) {
    const key = style.item(i)
    if (resource.test(style.getPropertyValue(key))) style.removeProperty(key)
  }
}

function cleanRules(rules: CSSRuleList) {
  for (const rule of rules) {
    if ('style' in rule && rule.style instanceof CSSStyleDeclaration) removeResources(rule.style)
    if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) cleanRules(rule.cssRules)
  }
}

function staticContent(source: string) {
  // template 内容在解析期间也不会请求资源。对话没有 Dock 路径或同源资源授权。
  const template = document.createElement('template')
  template.innerHTML = source
  for (const element of template.content.querySelectorAll('*')) {
    if (!staticElements.has(element.localName)) {
      element.remove()
      continue
    }
    if (element.localName === 'style' && resource.test(element.textContent)) {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(element.textContent)
      cleanRules(sheet.cssRules)
      element.textContent = Array.from(sheet.cssRules, rule => rule.cssText)
        .filter(css => !resource.test(css)).join('\n').replaceAll('<', '\\3c ')
    }
    for (let i = element.attributes.length - 1; i >= 0; i--) {
      const attribute = element.attributes[i]
      const name = attribute.name.toLowerCase()
      if (name === 'href' || name === 'xlink:href') {
        if (element.localName === 'a' || !/^#[\w.:-]+$/.test(attribute.value)) element.removeAttributeNode(attribute)
        else if (name === 'xlink:href') {
          if (!element.hasAttribute('href')) element.setAttribute('href', attribute.value)
          element.removeAttributeNode(attribute)
        }
      } else if (name.startsWith('on') || name.includes(':') && name !== 'xml:space' ||
        /^(?:xmlns|src|srcset|background|ping|target|autofocus|contenteditable|tabindex)$/.test(name)) {
        element.removeAttributeNode(attribute)
      } else if (resource.test(attribute.value)) {
        if (name === 'style' && (element instanceof HTMLElement || element instanceof SVGElement)) removeResources(element.style)
        else element.removeAttributeNode(attribute)
      }
    }
  }
  return template
}

const previewStyles = `
  :where(:root) {
    --fg: #35342f;
    --muted: #716d61;
    --border: #aaa693;
    --surface: #fff;
    --accent: #24688e;
    --success: #176d65;
    --warning: #936018;
    --error: #a64038;
    --c1: #c2dfea;
    --c2: #b9dfd1;
    --c3: #f2daaa;
    --c4: #efc5cf;
    --c5: #d9cfea;
    --c6: #b7e1e4;
    color-scheme: light;
  }
  :where(:root:not([color])) { color: var(--fg) }
  :where(:root:not([fill])) { fill: currentColor }
  :where(svg:not([font-family])) { font-family: ${fontFamily} }
  :where(svg text:not([fill], [stroke], [stroke-width], [paint-order], [style], [fill] *, [stroke] *)) {
    paint-order: stroke fill;
    stroke: var(--surface);
    stroke-width: 0.16em;
    stroke-linejoin: round;
  }
  @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important } }
`

const head = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">`
const fitGraphic = `<style>
  body { display: grid; grid-template: 100% / 100%; place-items: center; height: calc(100vh - 16px) }
  body > svg { display: block; max-width: 100%; max-height: 100% }
  body > svg[viewBox] { width: 100% !important; height: 100% !important; max-width: none !important }
</style>`

export type Preview = {
  srcDoc: string
  graphic?: string
  aspectRatio?: string
  maxHeight?: string
}

export function previewDocument(language: Language, source: string): Preview | null {
  const template = staticContent(source)
  if (language === 'html') {
    const html = template.innerHTML.trim()
    return html ? { srcDoc: `${head}<style>${previewStyles}</style><body>${html}</body>` } : null
  }
  const svg = template.content.firstElementChild
  for (const node of template.content.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return null
  }
  if (svg?.namespaceURI !== svgNamespace || svg.localName !== 'svg' || svg.nextElementSibling ||
    !/<\/svg\s*>/i.test(source) || !svg.querySelector('path,circle,ellipse,line,polygon,polyline,rect,text,use')) return null
  if (!svg.hasAttribute('viewBox')) {
    const width = Number(svg.getAttribute('width')?.replace(/px$/, ''))
    const height = Number(svg.getAttribute('height')?.replace(/px$/, ''))
    if (width > 0 && height > 0) svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  }
  const box = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0)) return null

  // 下载与预览使用同一份净化后的 SVG。主题随图保存，不依赖父页面或 iframe 的样式。
  const style = document.createElementNS(svgNamespace, 'style')
  style.textContent = previewStyles
  svg.prepend(style)
  const graphic = new XMLSerializer().serializeToString(svg)
  const aspectRatio = box && `${box[2]} / ${box[3]}`
  const maxHeight = language === 'mermaid' && box ? `min(65vh, ${Math.ceil(box[3] * 1.25) + 16}px)` : undefined
  return { srcDoc: `${head}${fitGraphic}<body>${graphic}</body>`, graphic, aspectRatio, maxHeight }
}

export function PreviewFrame({ language, preview, transform, interactive = false }: {
  language: Language; preview: Preview; transform?: string; interactive?: boolean
}) {
  const enlarged = transform !== undefined
  return <iframe className={enlarged ? 'console-preview graphic-expanded' : 'console-preview'}
    title={previewTitles[language] + (enlarged ? '（放大）' : '')} sandbox=""
    tabIndex={enlarged && !interactive ? -1 : undefined}
    style={enlarged ? { transform, pointerEvents: interactive ? 'auto' : 'none' } :
      preview.aspectRatio ? { aspectRatio: preview.aspectRatio, height: 'auto', maxHeight: preview.maxHeight } : undefined}
    referrerPolicy="no-referrer" srcDoc={preview.srcDoc} />
}

export function ConsolePreview({ language, content }: { language: Language; content: string }) {
  const preview = previewDocument(language, content)
  return preview ? <PreviewFrame language={language} preview={preview} /> : <>
    <p className="graphic-error" role="status">无法完整预览，已显示源码。</p>
    <pre>{content}</pre>
  </>
}
