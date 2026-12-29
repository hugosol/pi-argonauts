import { expect, type Locator, type Page, type Request } from '@playwright/test'
import { startLoopbackHttpServer } from '../support/support'

const code = '  const label = "A & B < C"\n\n  console.log(label)  '
const localResource = '/api/docks/reader/70726576696577/preview-probe.png'

export async function withPreviewSample(page: Page,
  run: (text: string, verify: (assistant: Locator) => Promise<void>) => Promise<void>) {
  const received: string[] = []
  const receiver = await startLoopbackHttpServer((request, response) => {
    received.push(request.url!)
    if (request.url === '/markdown.png') {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<link rel="icon" href="data:,"><p>主动打开成功</p>')
  })
  const url = receiver.baseURL
  const requests: string[] = []
  const record = (request: Request) => {
    if (request.url().startsWith(url + '/') || request.url().includes(localResource)) requests.push(request.url())
  }
  page.context().on('request', record)
  const event = `document.documentElement.dataset.executed='yes'; fetch('${url}/event')`
  const text = [
    '## 预览核对', '- 核对列表', '> 核对引用', '| 项目 | 状态 |\n| --- | --- |\n| 边界 | 已核对 |',
    `[主动打开](${url}/manual) ![图片说明](${url}/markdown.png)`,
    `\`\`\`js\n${code}\n\`\`\``,
    `\`\`\`html
<style>@import '${url}/style'; .console-markdown { display:none } .grid { display:grid; grid-template-columns:1fr 1fr } @media all { .grid span { background:url('${url}/nested') } } .grid a { background-image:image-set('${url}/set' 1x) }</style>
<meta http-equiv="refresh" content="0;url=${url}/redirect"><link rel="preload" as="image" href="${url}/preload">
<div class="grid" style="color:rgb(17, 82, 139); background-image:url('${url}/bg')" onclick="${event}">
  <span>静态排版</span><a href="${url}/jump" target="_top">保持原页</a>
</div>
<script>${event}</script><form action="${url}/submit"><button>提交</button></form>
<iframe src="${url}/frame"></iframe><object data="${url}/object"></object>
<img src="${url}/image" onerror="${event}"><img src="${localResource}">
\`\`\``,
    `\`\`\`svg
<svg viewBox="0 0 100 60" onload="${event}"><script>${event}</script>
  <image href="${url}/svg-image"/><circle cx="50" cy="30" r="21" fill="#2563eb" onclick="${event}"/>
</svg>
\`\`\``,
    `<svg viewBox="0 0 420 100"><rect x="10" y="5" width="80" height="50" fill="#15803d"/><image href="${localResource}"/>
      <rect x="100" y="5" width="140" height="50" fill="var(--c1)"/><text x="126" y="36" fill="var(--fg)">会话记录</text>
      <rect x="250" y="5" width="140" height="50" fill="var(--c2)"/><text x="276" y="36" fill="currentColor">阅读器</text>
      <rect x="10" y="65" width="380" height="30" fill="black"/><text x="150" y="86">深色背景文字</text></svg>`,
    `~~~mermaid\nflowchart LR\n A[问题] --> B[回答]\n click B "${url}/diagram"\n~~~`,
  ].join('\n\n')
  try {
    await run(text, async assistant => {
      await expect(assistant.getByRole('heading', { name: '预览核对' })).toBeVisible()
      await expect(assistant.getByRole('listitem').filter({ hasText: '核对列表' })).toBeVisible()
      await expect(assistant.locator('blockquote')).toHaveText('核对引用')
      await expect(assistant.getByRole('cell', { name: '已核对' })).toBeVisible()
      await expect(assistant).toContainText('图片说明')
      const frames = assistant.locator('iframe')
      await expect(assistant.getByTitle('HTML 预览')).toHaveCount(0)
      const source = assistant.locator('pre').filter({ hasText: '<img src=' })
      await expect(source).toBeVisible()
      const diagram = assistant.frameLocator('iframe[title="Mermaid 预览"]')
      await expect(diagram.locator('svg text')).toHaveText(['问题', '回答'])
      await expect(diagram.locator('svg text').first()).toBeVisible()
      const edge = diagram.locator('svg path').first()
      await expect(edge).not.toHaveCSS('stroke', 'none')
      expect(await edge.evaluate(path => (path as SVGPathElement).getTotalLength())).toBeGreaterThan(0)
      await expect(diagram.locator('script, a[href], [onclick]')).toHaveCount(0)
      const switchHtml = async (name: string) => {
        const button = assistant.getByRole('button', { name, exact: true })
        await button.scrollIntoViewIfNeeded()
        await expect(button).toBeInViewport()
        await button.hover()
        await button.click()
      }
      await switchHtml('预览')
      await expect(frames).toHaveCount(4)
      const html = assistant.frameLocator('iframe[title="HTML 预览"]')
      const left = html.getByText('静态排版')
      const right = html.getByText('保持原页')
      await expect(left).toHaveCSS('color', 'rgb(17, 82, 139)')
      const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()])
      expect(b!.x).toBeGreaterThan(a!.x)
      expect(b!.y).toBeCloseTo(a!.y, 0)
      await expect(html.locator('form, button, iframe, object')).toHaveCount(0)
      const initial = page.url()
      await right.click()
      const graphics = assistant.locator('iframe[title="SVG 预览"]')
      const circle = graphics.first().contentFrame().locator('circle')
      const colored = graphics.last().contentFrame()
      const rect = colored.locator('rect').first()
      const fills = await colored.locator('rect, text').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fill))
      expect(fills[1]).not.toBe(fills[3])
      expect(fills[1]).not.toBe(fills[2])
      expect(fills[3]).not.toBe(fills[4])
      const darkLabel = colored.getByText('深色背景文字')
      await expect(darkLabel).toHaveCSS('stroke', 'rgb(255, 255, 255)')
      await expect(darkLabel).toHaveCSS('paint-order', /^stroke/)
      await expect(circle).toHaveCSS('fill', 'rgb(37, 99, 235)')
      await circle.click()
      await expect(rect).toHaveCSS('fill', 'rgb(21, 128, 61)')
      await expect(rect).toBeVisible()
      for (const frame of await frames.all()) {
        await expect(frame.contentFrame().locator('html')).not.toHaveAttribute('data-executed', 'yes')
      }
      await expect(page).toHaveURL(initial)
      await expect(left).toBeVisible()
      await switchHtml('查看源码')
      await expect(assistant.getByTitle('HTML 预览')).toHaveCount(0)
      await expect(source).toBeVisible()
      await expect(assistant.locator('pre').filter({ hasText: 'console.log(label)' }).locator('.token.keyword')).toHaveText('const')
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(initial).origin })
      const copy = assistant.locator('.console-block').filter({ hasText: 'console.log(label)' }).getByRole('button', { name: '复制代码' })
      await copy.scrollIntoViewIfNeeded()
      await copy.hover()
      await expect(copy).toHaveCSS('opacity', '1')
      await copy.click()
      await expect(copy).toHaveText('已复制')
      const clipboard = await page.evaluate(() => navigator.clipboard.readText())
      expect(clipboard).toBe(process.platform === 'win32' ? code.replaceAll('\n', '\r\n') : code)
      expect(requests).toEqual([])
      expect(received).toEqual([])
      const opened = page.context().waitForEvent('page')
      await assistant.getByRole('link', { name: '主动打开' }).click()
      const linked = await opened
      await expect(linked.getByText('主动打开成功')).toBeVisible()
      await linked.close()
      expect(requests).toEqual([url + '/manual'])
      expect(received).toEqual(['/manual'])
      await assistant.getByRole('button', { name: /加载图片.*127\.0\.0\.1/ }).click()
      const picture = assistant.getByRole('img', { name: '图片说明' })
      await expect(picture).toHaveJSProperty('naturalWidth', 1)
      expect(received).toEqual(['/manual', '/markdown.png'])
    })
  } finally {
    page.context().off('request', record)
    await receiver.close()
  }
}
