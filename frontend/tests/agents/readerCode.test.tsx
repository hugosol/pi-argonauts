import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { ReaderCode } from '../../src/agents/ReaderCode'

it('copies all lines from a folded block and preserves blank lines, indentation and multiline tokens when expanded', async () => {
  const user = userEvent.setup()
  const first = '/* comment\r\n' + '\r\n'.repeat(28) + '  line 30\r\n'
  const content = first + '\tline 31 */\r\nconst x = "<b>"  '
  const { container } = render(<ReaderCode language="ts" content={content} />)
  await act(() => vi.dynamicImportSettled())
  const code = container.querySelector('pre > code')!
  expect(code.textContent).toBe(first)
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(await navigator.clipboard.readText()).toBe(content)
  const toggle = screen.getByRole('button', { name: '展开代码' })
  toggle.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(code.querySelector('.token.keyword')).toHaveTextContent('const'))
  expect(code.textContent).toBe(content)
  expect(code.querySelector('b')).toBeNull()
  expect(screen.getByText('line 31 */')).toHaveClass('comment')
  const wrap = screen.getByRole('button', { name: '自动换行' })
  await user.click(wrap)
  expect(wrap).toHaveAttribute('aria-pressed', 'true')
  expect(code.textContent).toBe(content)
})

it('keeps unified diff file headers separate from added and removed rows', () => {
  const content = '--- a/file\n+++ b/file\n@@ -1 +1 @@\n-before\n+after\n context'
  const { container } = render(<ReaderCode language="Diff" content={content} />)
  expect(container.querySelector('[data-change="added"]')).toHaveTextContent('+after')
  expect(container.querySelector('[data-change="removed"]')).toHaveTextContent('-before')
  expect(container.querySelector('pre')?.textContent).toBe(content)
})
