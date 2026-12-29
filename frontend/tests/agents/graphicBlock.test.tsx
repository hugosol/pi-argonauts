import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { previewDocument } from '../../src/agents/ConsolePreview'
import { GraphicBlock } from '../../src/agents/GraphicBlock'

it('keeps local paint and geometry but removes executable and external references from the standalone SVG', () => {
  const result = previewDocument('svg', `<svg width="320" height="160" xml:base="file:///probe/" onload="probe()">
    <style>rect { fill: url(#wash); stroke: url(probe.svg#edge) }</style>
    <defs><linearGradient id="wash"><stop stop-color="var(--c2)" /></linearGradient></defs>
    <a href="probe.html"><rect id="box" width="90" height="40"/></a>
    <use xlink:href="#box" x="100"/><use href="probe.svg#box"/>
    <script>probe()</script><foreignObject><div>probe</div></foreignObject>
    <image href="probe.png"/><animate attributeName="href" to="probe"/>
  </svg>`)
  const saved = new DOMParser().parseFromString(result!.graphic!, 'image/svg+xml')
  expect(saved.documentElement.namespaceURI).toBe('http://www.w3.org/2000/svg')
  expect(saved.documentElement.getAttribute('viewBox')).toBe('0 0 320 160')
  expect(saved.querySelector('use')?.getAttribute('href')).toBe('#box')
  expect(saved.documentElement.textContent).toMatch(/url\(['"]?#wash['"]?\)/)
  expect(saved.documentElement.textContent).toContain('--c2:')
  expect(saved.querySelector('script, foreignObject, image, animate, [onload], a[href]')).toBeNull()
  expect(result!.graphic).not.toContain('probe')
})

it('falls back to the exact copyable source when a graphic cannot be displayed', async () => {
  const user = userEvent.setup()
  const content = '<svg viewBox="0 0 0 60"><path d="M0 0H60"/></svg>'
  render(<GraphicBlock language="svg" content={content} />)
  expect(screen.getByText(/无法渲染 SVG/)).toBeVisible()
  expect(screen.queryByTitle('SVG 预览')).toBeNull()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(content)
})

it('does not carry HTML preview permission across a replacement answer', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<GraphicBlock language="html" content="<b>第一版</b>" />)
  await user.click(screen.getByRole('button', { name: '预览' }))
  expect(screen.getByTitle('HTML 预览')).toHaveAttribute('sandbox', '')
  rerender(<GraphicBlock language="html" content="<b>第二版</b>" />)
  expect(screen.queryByTitle('HTML 预览')).toBeNull()
  expect(screen.getByRole('button', { name: '预览' })).toBeVisible()
})
