import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ConversationBody } from '../../src/agents/ConversationBody'
import { ReaderProse } from '../../src/sessions/ReaderQuestion'

const svg = '<svg viewBox="0 0 20 20"><circle r="5"/></svg>'
const diagram = 'sequenceDiagram\n  Alice->>Bob: Hello'

it('renders ordinary prose starting on the same line as the end of an SVG', () => {
  render(<ConversationBody role="assistant" text={'```svg\n' + svg + ' 这是最终方案。'} />)
  expect(screen.getByTitle('SVG 预览')).toBeVisible()
  expect(screen.getByText('这是最终方案。', { selector: 'p' })).toBeVisible()
})

it('keeps the complete HTML document separate from the following paragraph', () => {
  const html = '<!doctype html><html><body><b>示例</b></body></html>'
  const { container } = render(<ConversationBody role="assistant" text={`~~~html\n${html}\n\n接下来检查结果。`} />)
  expect(container.querySelector('pre')?.textContent).toBe(html)
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  expect(screen.getByTitle('HTML 预览')).toHaveAttribute('sandbox', '')
  expect(screen.getByText('接下来检查结果。', { selector: 'p' })).toBeVisible()
})

it('recovers a heading after a complete JSON value with nested braces and strings', () => {
  const json = '{"items":[{"name":"}"}]}'
  const { container } = render(<ConversationBody role="assistant" text={`~~~json\n${json}\n\n## 参数说明`} />)
  expect(container.querySelector('pre')?.textContent).toBe(json)
  expect(screen.getByRole('heading', { name: '参数说明' })).toBeVisible()
})

it('renders both a valid Mermaid diagram and the following heading', async () => {
  render(<ConversationBody role="assistant" text={`~~~mermaid\n${diagram}\n\n## 消息流`} />)
  expect(screen.queryByText(/未闭合/)).toBeNull()
  expect(await screen.findByTitle('Mermaid 预览', {}, { timeout: 5000 })).toBeVisible()
  expect(screen.getByRole('heading', { name: '消息流' })).toBeVisible()
})

it.each([
  ['json', '{"broken": true,}\n\n## 参数说明'],
  ['mermaid', 'not-a-diagram\n\n## 消息流'],
  ['mermaid', `${diagram}\n\n## 消息流\n\n## 备注`],
])('leaves an invalid or ambiguous %s example intact as readable source: %s', async (language, source) => {
  const { container } = render(<ConversationBody role="assistant" text={`~~~${language}\n${source}`} />)
  expect((await screen.findByText(/未闭合/)).closest('[role="status"]')).toBeVisible()
  expect(container.querySelector('pre')?.textContent).toBe(source)
  expect(screen.queryByRole('heading')).toBeNull()
})

it('shows the entire unclosed code block in the reader instead of folding away the final lines', () => {
  const source = 'echo ready\n'.repeat(40) + '\n## 仍是源码'
  const { container } = render(<ConversationBody role="assistant" text={'```sh\n' + source} prose={ReaderProse} />)
  expect(screen.getByText(/未闭合/).closest('[role="status"]')).toBeVisible()
  expect(container.querySelector('pre')?.textContent).toBe(source)
  expect(screen.queryByRole('heading')).toBeNull()
})

it('shows a complete final SVG without warning about its missing fence', () => {
  render(<ConversationBody role="assistant" text={'```svg\n' + svg} />)
  expect(screen.getByTitle('SVG 预览')).toBeVisible()
  expect(screen.queryByText(/未闭合/)).toBeNull()
})

it('keeps trailing Markdown inside an explicitly closed SVG fence', () => {
  const source = svg + '\n\n## 这是示例'
  const { container } = render(<ConversationBody role="assistant" text={'```svg\n' + source + '\n```\n\n## 正文'} />)
  expect(container.querySelector('pre')?.textContent).toBe(source)
  expect(screen.queryByRole('heading', { name: '这是示例' })).toBeNull()
  expect(screen.getByRole('heading', { name: '正文' })).toBeVisible()
})

it('leaves an example fence inside a longer Markdown fence untouched', () => {
  const example = '```svg\n' + svg + '\n```\n\n## 示例标题'
  const { container } = render(<ConversationBody role="assistant" text={'````markdown\n' + example + '\n````'} />)
  expect(container.querySelector('pre')?.textContent).toBe(example)
  expect(screen.queryByTitle('SVG 预览')).toBeNull()
  expect(screen.queryByText(/未闭合/)).toBeNull()
})

it('does not recursively repair a second SVG with the same fence marker', () => {
  const second = `${svg}\n\n## 第二节`
  const { container } = render(<ConversationBody role="assistant" text={'```svg\n' + svg + '\n\n## 第一节\n\n```svg\n' + second} />)
  expect(screen.getByRole('heading', { name: '第一节' })).toBeVisible()
  expect(screen.getByTitle('SVG 预览')).toBeVisible()
  expect(container.querySelector('pre')?.textContent).toBe(second)
})

it.each([false, true])('recovers only the first fence in a message (native image between fences: %s)', image => {
  const first = '```svg\n' + svg + '\n\n## 第一节\n\n'
  const second = '{"value":2}\n\n## 第二节'
  const images = image ? [{ offset: first.length, src: 'data:image/png;base64,iVBORw0KGgo=' }] : undefined
  const { container } = render(<ConversationBody role="assistant" text={first + '~~~json\n' + second} images={images} />)
  expect(screen.getByRole('heading', { name: '第一节' })).toBeVisible()
  if (image) expect(screen.getByRole('img', { name: '会话图片' })).toBeVisible()
  expect(screen.queryByRole('heading', { name: '第二节' })).toBeNull()
  expect(container.querySelector('pre')?.textContent).toBe(second)
})
