import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { expect, it } from 'vitest'
import { directiveComponents, remarkReaderDirectives } from '../../src/agents/readerDirectives'

function show(source: string, extra?: Components) {
  return render(<Markdown skipHtml remarkPlugins={[remarkGfm, remarkReaderDirectives]}
    components={{ ...directiveComponents, ...extra }}>{source}</Markdown>)
}

it.each([':::', '::::'])('nests %stabs without blank lines and activates panels with the keyboard', async fence => {
  const user = userEvent.setup()
  const { container } = show(`前文
${fence}tabs 示例
:::tab TypeScript
:::tip 类型
**字符串**
:::
:::
:::tab Python
:::details 结果
- 通过
- 跳过
:::
:::
${fence}
后文`)
  const tabs = within(screen.getByRole('tablist', { name: '示例' }))
  const first = tabs.getByRole('tab', { name: 'TypeScript', selected: true })
  const second = tabs.getByRole('tab', { name: 'Python' })
  expect(screen.getByText('前文')).toBeVisible()
  expect(container.textContent).not.toContain(':::')
  expect(screen.getByRole('complementary', { name: '类型' }).querySelector('strong')).toHaveTextContent('字符串')
  first.focus()
  await user.keyboard('{ArrowLeft}')
  expect(second).toHaveFocus()
  const panel = screen.getByRole('tabpanel', { name: 'Python' })
  expect(second).toHaveAttribute('aria-controls', panel.id)
  await user.click(within(panel).getByText('结果'))
  expect(within(panel).getByText('跳过')).toBeVisible()
  second.focus()
  await user.keyboard('{Home}')
  expect(first).toHaveFocus()
  expect(panel).not.toBeVisible()
  await user.click(second)
  expect(within(panel).getByText('通过')).toBeVisible()
  expect(screen.getByText('后文')).toBeVisible()
})

it('preserves nested code and Markdown copy offsets, including CRLF and preceding Unicode', () => {
  const table = '| 键 | 值 |\r\n| - | - |\r\n| a | 1 |'
  const code = '~~~text\r\n:::warning\r\n:::details\r\n:::\r\n~~~'
  const source = ['起点', ':::columns', ':::column 左', table, ':::', ':::column 右',
    ':::cards', ':::card 示例', code, ':::', ':::', ':::', ':::', '终点'].join('\r\n')
  show(source, {
    table: ({ node }) => <pre data-testid="table-source">{source.slice(node?.position?.start.offset, node?.position?.end.offset)}</pre>,
    pre: ({ node }) => <pre data-testid="code-source">{source.slice(node?.position?.start.offset, node?.position?.end.offset)}</pre>,
  })
  expect(screen.getByTestId('table-source').textContent).toBe(table)
  expect(screen.getByTestId('code-source').textContent).toBe(code)
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.getByText('示例')).toBeVisible()
  expect(screen.getByText('终点')).toBeVisible()
})

it('distinguishes GitHub callouts from ordinary quotes and escaped examples', () => {
  const { container } = show(`> [!IMPORTANT]
> **确认**后继续。

> [!CAUTION]
>
> 检查数据。

> [!OTHER]
> 原样保留。

> \\[!TIP]
> 普通引用。

\`:::warning\``)
  expect(screen.getByRole('complementary', { name: '重要' }).querySelector('strong')).toHaveTextContent('确认')
  expect(screen.getByRole('complementary', { name: '小心' })).toHaveTextContent('检查数据。')
  expect(container.querySelectorAll('blockquote')).toHaveLength(2)
  expect(container).toHaveTextContent('[!OTHER]')
  expect(container).toHaveTextContent('[!TIP]')
  expect(container.querySelector('code')).toHaveTextContent(':::warning')
})

it('keeps the hierarchy of plain tree lines and renders line-based steps and metrics as lists', () => {
  const { container } = show(`:::tree
src/
  index.ts
:::
:::steps
安装
启动
:::
:::stats
成功: 42
失败: 0
:::`)
  expect(container.querySelector('.reader-tree p')?.textContent).toBe('src/\n  index.ts')
  expect(container.querySelector('ol li:last-child')).toHaveTextContent('启动')
  expect(container.querySelector('ul li:first-child')).toHaveTextContent('成功: 42')
})

it.each([
  ':::unknown\n:::tip\n正文\n:::\n:::',
  ':::details 没有结束\n:::note\n正文\n:::',
  '::::warning\n正文\n:::',
  ':::tab 孤立标签\n正文\n:::',
  ':::tabs\n:::tab 正常\n正文\n:::\n不能吞掉这行\n:::',
])('does not discard invalid container syntax or its body: %s', source => {
  const { container } = show(source)
  expect(container.textContent?.trim()).toBe(source)
  expect(container.querySelector('aside, details, [role="tab"]')).toBeNull()
})

it('treats directive titles as text, not active HTML or attributes', () => {
  const { container } = show(':::note <img src=x onerror=alert(1)>\n内容\n:::')
  expect(screen.getByRole('complementary')).toHaveTextContent('<img src=x onerror=alert(1)>')
  expect(container.querySelector('img, [onerror]')).toBeNull()
})
