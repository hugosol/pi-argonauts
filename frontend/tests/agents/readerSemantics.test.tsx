import { render } from '@testing-library/react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { expect, it } from 'vitest'
import { remarkReaderSemantics, semanticComponents } from '../../src/agents/readerSemantics'

function read(paragraphs: string[], assistant = true, continuedQuestion = false) {
  const { container } = render(<Markdown components={semanticComponents}
    remarkPlugins={[remarkGfm, remarkMath, [remarkReaderSemantics, { assistant, continuedQuestion }]]}>
    {paragraphs.join('\n\n')}
  </Markdown>)
  return container
}

it('keeps technical references whole without decorating commands, links, math or ordinary words and numbers', () => {
  const article = read([
    '修改src/model.ts:128，检查 `C:\\dev\\user.ts:19:4`、`README.md:7` 和 `https://example.org/a`。',
    'NODE_ENV a123bc4 Ctrl+Shift+P `Alt+Enter`',
    '[OTHER_KEY](https://example.org/) $MATH_TOKEN$ `echo TEST_PARAMETER`',
    'A/B HTTP 12:00 12345678 #a1b2c3d counting',
    '```text\nAPP_VERSION src/model.ts:128\n```',
  ], false)
  const texts = (selector: string) => Array.from(article.querySelectorAll(selector), item => item.textContent)
  expect(texts('.reader-token-path')).toEqual(['src/model.ts:128', 'C:\\dev\\user.ts:19:4', 'README.md:7'])
  expect(texts('code.reader-token-url')).toEqual(['https://example.org/a'])
  expect(texts('.reader-token-env')).toEqual(['NODE_ENV'])
  expect(texts('.reader-token-hash')).toEqual(['a123bc4'])
  expect(texts('kbd, code.reader-token-key')).toEqual(['Ctrl+Shift+P', 'Alt+Enter'])
  expect(article.querySelector('a')).toHaveAttribute('href', 'https://example.org/')
  expect(article.querySelector('pre code')).toHaveTextContent('APP_VERSION src/model.ts:128')
})

it('preserves original question text and emphasis, and scopes recommendations to top-level boundaries', () => {
  const article = read([
    '推荐：开场', '❓ **Q01** - **是否继续？**', '➡️ **推荐**：继续。',
    '> ---', '> Q3：引用', '**建议**：复核。', '### Q2 — 提交吗？', '推荐：提交。',
    '---', 'Q1–Q8 已确认', '建议：结束。',
  ])
  expect(Array.from(article.querySelectorAll('.reader-question-badge'), badge => badge.textContent)).toEqual(['Q01', 'Q2'])
  expect(article.querySelector('strong .reader-question-badge')).toHaveTextContent('Q01')
  const question = article.querySelector('[data-reader-signal="numbered"]')!
  expect(question.textContent).toBe('❓ Q01 - 是否继续？')
  expect(question.querySelector('svg')).toBeNull()
  expect(Array.from(article.querySelectorAll('[data-reader-signal="recommendation"]'), p => p.textContent))
    .toEqual(['➡️ 推荐：继续。', '建议：复核。', '推荐：提交。'])
})

it('keeps recommendations after a native image until the next question separator', () => {
  const article = read(['建议：继续。', '---', '推荐：其他。'], true, true)
  expect(article.firstElementChild).toHaveAttribute('data-reader-signal', 'recommendation')
  expect(article.lastElementChild).not.toHaveAttribute('data-reader-signal')
})

it.each([true, false])('only replaces assistant paragraph markers, not quoted or embedded examples (assistant: %s)', assistant => {
  const markers = ['❓', '➡️', '✅', '❌', '⚠️', '💡', '📌', '🔍']
  const article = read([
    ...markers.map(marker => `${marker} 内容`), '正文 ✅', '> ⚠️ 引用', '`❌ 行内`', '```\n💡 示例\n```',
  ], assistant)
  expect(Array.from(article.querySelectorAll('svg'), icon => icon.parentElement?.textContent)).toEqual(assistant ? markers : [])
  expect(article.querySelector('[data-reader-signal="recommendation"]')).toBeNull()
})
