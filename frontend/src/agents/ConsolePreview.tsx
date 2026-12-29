import './console-preview.css'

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

function previewDocument(source: string) {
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
      if (name.startsWith('on') || /^(?:src|srcset|background|ping|target|autofocus|contenteditable|tabindex)$/.test(name)) {
        element.removeAttributeNode(attribute)
      } else if (name === 'href' || name === 'xlink:href') {
        if (element.localName === 'a' || !attribute.value.startsWith('#')) element.removeAttributeNode(attribute)
      } else if (resource.test(attribute.value)) {
        if (name === 'style' && (element instanceof HTMLElement || element instanceof SVGElement)) removeResources(element.style)
        else element.removeAttributeNode(attribute)
      }
    }
  }
  const svg = template.content.querySelector('svg:only-child')
  const box = svg?.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const aspectRatio = box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0
    ? `${box[2]} / ${box[3]}` : undefined
  const srcDoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<style>${previewStyles}</style><body>${template.innerHTML}</body>`
  return { srcDoc, aspectRatio }
}

const previewStyles = `
  :where(:root) {
    --fg: #1e293b;
    --muted: #475569;
    --border: #64748b;
    --surface: #fff;
    --accent: #1d4ed8;
    --success: #047857;
    --warning: #b45309;
    --error: #b91c1c;
    --c1: #bfdbfe;
    --c2: #a7f3d0;
    --c3: #fde68a;
    --c4: #fecdd3;
    --c5: #ddd6fe;
    --c6: #a5f3fc;
    color-scheme: light;
    color: var(--fg);
    fill: currentColor;
  }
  :where(svg text:not([fill], [stroke], [stroke-width], [paint-order], [style], [fill] *, [stroke] *)) {
    paint-order: stroke fill;
    stroke: var(--surface);
    stroke-width: 0.16em;
    stroke-linejoin: round;
  }
  body > svg:only-child { display:block; max-width:100%; max-height:calc(100vh - 16px); margin:auto }
`

const previewTitles = { html: 'HTML 预览', svg: 'SVG 预览', mermaid: 'Mermaid 预览' }

export function ConsolePreview({ language, content }: { language: keyof typeof previewTitles; content: string }) {
  const { srcDoc, aspectRatio } = previewDocument(content)
  return <iframe className="console-preview" title={previewTitles[language]} sandbox=""
    style={language !== 'html' && aspectRatio ? { aspectRatio, height: 'auto' } : undefined}
    referrerPolicy="no-referrer" srcDoc={srcDoc} />
}
