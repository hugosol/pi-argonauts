import { describe, expect, it } from 'vitest'
import { backgroundCss } from '../../src/tasks/backgroundCss'

describe('Task 卡面绘制边界', () => {
  it('保留独立绘制层、伪元素、渐变和关键帧', () => {
    const css = backgroundCss(`.background { background: linear-gradient(#aaa, #333); }
      .background > .layer:nth-child(2)::after { content: ''; animation: fog 5s linear infinite; }
      @keyframes fog { 0%, 100% { opacity: .2 } 50% { opacity: .8 } }`)
    expect(css).toContain('linear-gradient(')
    expect(css).toContain('.layer:nth-child(2)::after')
    expect(css).toContain('@keyframes fog')
  })
  it.each([
    '.layer { background: url(./moon.webp) }',
    '.layer { background: url(data:image/svg+xml,abc) }',
    '.layer { background: image-set("moon.png" 1x) }',
    '.layer { background: u\\72l(./moon.webp) }',
    '@import "other.css";',
    ':host { display: none }',
    '.layer, button { opacity: 0 }',
    '.layer { position: fixed }',
    '.layer { pointer-events: auto }',
    '.layer { animation-play-state: running !important }',
    '.layer::before { content: "确认" }',
    '@keyframes fog { 50% { background: url(other) } }',
    '.layer { color: var(--nier-info) }',
    '<script>bad()</script>',
  ])('丢弃含非绘制内容的整份背景：%s', rule => {
    expect(() => backgroundCss('.background { background: black }' + rule)).toThrow()
  })
})
