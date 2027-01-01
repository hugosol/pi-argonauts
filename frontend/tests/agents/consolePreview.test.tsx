import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { pictureResponse, stubObjectUrls } from '../support/media'
import { ConsoleMarkdown } from '../../src/agents/ConsoleMarkdown'

afterEach(() => vi.unstubAllGlobals())

function preview(title: string) {
  const frame = screen.getByTitle(title) as HTMLIFrameElement
  return new DOMParser().parseFromString(frame.srcdoc, 'text/html')
}

it('shows copyable HTML source until the user opens its isolated preview', async () => {
  const user = userEvent.setup()
  const html = `<!doctype html><html><head><style>strong { color: red }</style></head>
    <body><section style="display:grid"><strong>排版示例</strong></section></body></html>`
  const { container } = render(<ConsoleMarkdown text={`~~~HTML\n${html}\n~~~`} />)
  expect(container.querySelector('pre')?.textContent).toBe(html)
  expect(screen.queryByTitle('HTML 预览')).toBeNull()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(html)
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  const doc = preview('HTML 预览')
  expect(doc.querySelector('section')?.style.display).toBe('grid')
  expect(doc.querySelector('strong')?.textContent).toBe('排版示例')
  expect(doc.documentElement.textContent).toContain('strong { color: red }')
  expect(screen.queryByText('排版示例')).toBeNull()
  await user.click(screen.getByRole('button', { name: '查看源码' }))
  expect(screen.queryByTitle('HTML 预览')).toBeNull()
  expect(container.querySelector('pre')?.textContent).toBe(html)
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
  expect(container.querySelector('iframe, svg:not(button > svg[aria-hidden=true]), [onclick]')).toBeNull()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(xml)
})

it('resolves local Markdown and HTML pictures without navigating to paths or loading remote content', async () => {
  const blobs = stubObjectUrls()
  const requests = vi.fn((_input: string) => pictureResponse())
  vi.stubGlobal('fetch', requests)
  const cwd = 'E:\\项目 A'
  const { container } = render(<ConsoleMarkdown cwd={cwd} text={[
    '<img src=".test-artifacts/native-session-reader/media/mermaid.png" alt="图示">',
    '![运行结果](out/截图%20%26%20结果.png)',
    '![绝对路径](D:/images/chart.svg)',
    '注释 <img src="D:\\照片\\原图.png" alt="原图" onerror="bad()">',
    '![本机](file:///C:/Temp/a%20b.bmp)',
    '![其他接口](/api/docks/reader/secret)',
    '[资料](https://example.org) ![封面](https://example.org/a)',
  ].join('\n\n')} />)
  expect(screen.getByRole('link', { name: '资料' })).toHaveAttribute('href', 'https://example.org')
  expect(container).toHaveTextContent('封面')
  expect(container.querySelector('[onerror], link')).toBeNull()
  await vi.waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(6))
  const urls = requests.mock.calls.map(([path]) => new URL(path, location.origin))
  for (const image of screen.getAllByRole<HTMLImageElement>('img')) expect(blobs.has(image.src)).toBe(true)
  expect(urls.map(url => url.searchParams.get('src'))).toEqual([
    '.test-artifacts/native-session-reader/media/mermaid.png', 'out/截图 & 结果.png',
    'D:/images/chart.svg', 'D:\\照片\\原图.png', 'file:///C:/Temp/a%20b.bmp', '/api/docks/reader/secret',
  ])
  for (const url of urls) expect(url.origin + url.pathname).toBe(location.origin + '/api/conversation-images')
  for (const url of urls.slice(0, 2)) expect(url.searchParams.get('cwd')).toBe(cwd)
})

it('keeps adjacent image tags in order and ignores image examples in code', async () => {
  stubObjectUrls()
  vi.stubGlobal('fetch', vi.fn(pictureResponse))
  const example = '<img src="a.png"\n     alt="示例一">\n\n<img src="b.png"\n     alt="示例二">'
  const { container } = render(<ConsoleMarkdown cwd="D:/work" text={[
    '<img src="1.png" alt="一">\n<img src="2.png" alt="二">',
    '`<img src="3.png" alt="示例">`',
    '```text\n![示例](4.png)\n```',
    '```html\n' + example + '\n```',
  ].join('\n\n')} />)
  expect((await screen.findAllByRole('img')).map(image => image.getAttribute('alt'))).toEqual(['一', '二'])
  expect(container.querySelector('iframe')).toBeNull()
  expect(Array.from(container.querySelectorAll('pre'), block => block.textContent)).toContain(example)
})

it('shows embedded pictures without opening arbitrary schemes, network shares or data links', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const { container } = render(<ConsoleMarkdown text={[
    `![内嵌图](${png})`, `<img src="${png}" alt="原图" onload="bad()">`,
    `![不可用](javascript:bad) ![目录](file://nas/shared/private.png) [下载](${png})`,
    '![共享](//nas/share/a.png) ![未知](data:text/plain;base64,YQ==)',
  ].join('\n\n')} />)
  expect(screen.getByRole('img', { name: '内嵌图' })).toHaveAttribute('src', png)
  expect(screen.getByRole('img', { name: '原图' })).toHaveAttribute('src', png)
  expect(screen.getAllByRole('img')).toHaveLength(2)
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
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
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
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  const doc = preview('HTML 预览')
  expect(doc.querySelector('path')?.getAttribute('d')).toBe('M0 0 H20')
  expect(doc.querySelector('script, iframe, embed, form, button, animate, foreignObject, base, link, [onclick], [onload]')).toBeNull()
  expect(doc.documentElement.outerHTML).not.toContain('payload')
})
