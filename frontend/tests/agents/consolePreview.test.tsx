import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { ConsoleMarkdown } from '../../src/agents/ConsoleMarkdown'

function preview(title: string) {
  const frame = screen.getByTitle(title) as HTMLIFrameElement
  return new DOMParser().parseFromString(frame.srcdoc, 'text/html')
}

it('shows HTML layout and styles without opening the source or bringing markup into the page', () => {
  const html = `<!doctype html><html><head><style>strong { color: red }</style></head>
    <body><section style="display:grid"><strong>排版示例</strong></section></body></html>`
  render(<ConsoleMarkdown text={`~~~HTML\n${html}\n~~~`} />)
  const doc = preview('HTML 预览')
  expect(doc.querySelector('section')?.style.display).toBe('grid')
  expect(doc.querySelector('strong')?.textContent).toBe('排版示例')
  expect(doc.documentElement.textContent).toContain('strong { color: red }')
  expect(screen.queryByText('排版示例')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it.each([
  '```svg\n<svg viewBox="0 0 30 30"><circle r="8"/></svg>\n```',
  '<svg viewBox="0 0 30 30"><circle r="8"/></svg>',
  '<svg viewBox="0 0 30 30">\n  <circle r="8"/>\n</svg>',
  '<svg viewBox="0 0 30 30">\n\n  <circle r="8"/>\n\n</svg>',
])('displays the isolated graphic among surrounding Markdown: %s', graphic => {
  render(<ConsoleMarkdown text={`## 图示\n\n${graphic}\n\n**说明**`} />)
  expect(screen.getByRole('heading', { name: '图示' })).toBeVisible()
  expect(preview('SVG 预览').querySelector('svg > circle')?.getAttribute('r')).toBe('8')
  expect(screen.getByText('说明')).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

it('keeps XML code copyable and leaves arbitrary HTML, inline and incomplete SVG out of previews', async () => {
  const user = userEvent.setup()
  const xml = '  <svg>\n    <text>A &amp; B</text>\n  </svg>'
  const text = ['<div onclick="bad()">原始 HTML</div>', '行内 <svg><circle/></svg>', '`<svg></svg>`',
    `\`\`\`xml\n${xml}\n\`\`\``, '<svg><circle/>'].join('\n\n')
  const { container } = render(<ConsoleMarkdown text={text} />)
  expect(container.querySelector('iframe, svg, [onclick]')).toBeNull()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(xml)
})

it('keeps Markdown link activation and image descriptions without loading images', () => {
  const { container } = render(<ConsoleMarkdown text={'[资料](https://example.org) ![封面](https://example.org/a) ![本机](/api/docks/reader/test)'} />)
  expect(screen.getByRole('link', { name: '资料' })).toHaveAttribute('href', 'https://example.org')
  expect(container).toHaveTextContent('封面')
  expect(container).toHaveTextContent('本机')
  expect(container.querySelector('img, link')).toBeNull()
})

it('shows embedded pictures but never treats file paths or data links as images to fetch', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const { container } = render(<ConsoleMarkdown text={[
    `![内嵌图](${png})`, `<img src="${png}" alt="原图" onload="bad()">`,
    `![不可用](file:///secret.png) ![目录](/api/docks/reader/private) [下载](${png})`,
  ].join('\n\n')} />)
  expect(screen.getByRole('img', { name: '内嵌图' })).toHaveAttribute('src', png)
  expect(screen.getByRole('img', { name: '原图' })).toHaveAttribute('src', png)
  expect(container.querySelector('[onload], a[href^="data:"]')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(container).toHaveTextContent('不可用')
  expect(container).toHaveTextContent('目录')
})

it('does not carry permission to another image on a refreshed reply', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<ConsoleMarkdown text="![说明](https://example.org/one.png)" />)
  await user.click(screen.getByRole('button', { name: /加载图片.*example.org/ }))
  const picture = screen.getByRole('img', { name: '说明' })
  expect(picture).toHaveAttribute('src', 'https://example.org/one.png')
  expect(picture).toHaveAttribute('referrerpolicy', 'no-referrer')
  fireEvent.error(picture)
  expect(screen.getByRole('status')).toHaveTextContent('图片加载失败')
  await user.click(screen.getByRole('button', { name: /重新加载/ }))
  expect(screen.getByRole('img', { name: '说明' })).toHaveAttribute('src', 'https://example.org/one.png')
  rerender(<ConsoleMarkdown text="![说明](https://example.org/two.png)" />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('button', { name: /加载图片/ })).toBeVisible()
})

it('keeps invalid Mermaid readable and copyable beside a valid diagram', async () => {
  const user = userEvent.setup()
  const invalid = 'not-a-diagram <script>bad()</script>'
  render(<ConsoleMarkdown text={`~~~mermaid\n${invalid}\n~~~\n\n~~~Mermaid\nsequenceDiagram\n Alice->>Bob: Hello\n~~~`} />)
  await screen.findByTitle('Mermaid 预览', {}, { timeout: 5000 })
  expect(preview('Mermaid 预览').querySelector('svg')?.textContent).toContain('Hello')
  expect(await screen.findByText(/无法渲染 Mermaid/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(invalid)
})

it('retains local CSS and SVG gradients without requesting CSS resources', () => {
  const html = `<style>@import 'outside.css'; div { display:grid; background:url(outside.png) }</style>
    <div style="color:red; background-image:url(outside.gif)">内容</div>
    <svg><path fill="url(#local)" stroke="url(outside.svg#paint)" /></svg>`
  render(<ConsoleMarkdown text={`~~~html\n${html}\n~~~`} />)
  const doc = preview('HTML 预览')
  expect(doc.querySelector('div')?.style.color).toBe('red')
  expect(doc.querySelector('path')?.getAttribute('fill')).toBe('url(#local)')
  expect(doc.documentElement.outerHTML).not.toContain('outside')
  expect(doc.documentElement.textContent).toMatch(/display:\s*grid/)
})

it('removes active content, navigation and resource references from both HTML and SVG', () => {
  const untrusted = `<base href="/api/docks/reader/secret/"><link rel="preload" href="payload">
    <meta http-equiv="refresh" content="0;url=payload"><iframe srcdoc="payload"></iframe>
    <form action="payload"><button>提交</button></form><img src="payload" srcset="payload 1x">
    <a href="payload" ping="payload" onclick="bad()">导航</a>
    <svg onload="bad()"><script>bad()</script><image xlink:href="payload"/>
      <animate attributeName="href" to="payload"/><foreignObject><embed src="payload"></foreignObject>
      <path d="M0 0 H20"/></svg>`
  render(<ConsoleMarkdown text={`\`\`\`html\n${untrusted}\n\`\`\``} />)
  const doc = preview('HTML 预览')
  expect(doc.querySelector('path')?.getAttribute('d')).toBe('M0 0 H20')
  expect(doc.querySelector('script, iframe, embed, form, button, animate, foreignObject, base, link, [onclick], [onload]')).toBeNull()
  expect(doc.documentElement.outerHTML).not.toContain('payload')
})
