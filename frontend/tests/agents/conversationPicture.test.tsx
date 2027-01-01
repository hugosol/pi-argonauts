import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { pictureResponse, stubObjectUrls } from '../support/media'
import { ConversationPicture } from '../../src/agents/ConversationPicture'

afterEach(() => vi.unstubAllGlobals())

function localFile() {
  const urls = stubObjectUrls()
  vi.stubGlobal('fetch', vi.fn(pictureResponse))
  return urls
}

const local = '/api/conversation-images?src=report.png&cwd=C%3A%2Fwork'

it('identifies a broken local picture and lets the reader reload that file in place', async () => {
  const user = userEvent.setup()
  const urls = localFile()
  render(<p>附图：<ConversationPicture src={local} alt="统计图" /></p>)
  const picture = await screen.findByRole<HTMLImageElement>('img', { name: '统计图' })
  expect(picture).toHaveAttribute('loading', 'lazy')
  expect(picture).toHaveAttribute('referrerpolicy', 'no-referrer')
  fireEvent.error(picture)
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('统计图')
  expect(status).toHaveTextContent(/失效|无法读取/)
  await user.click(screen.getByRole('button', { name: '重新加载' }))
  const reloaded = await screen.findByRole<HTMLImageElement>('img', { name: '统计图' })
  expect(urls.has(picture.src)).toBe(false)
  expect(urls.has(reloaded.src)).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('status')).toBeNull()
})

it('zooms a picture without changing the original download or replacing the conversation', async () => {
  const user = userEvent.setup()
  localFile()
  render(<p>查看<ConversationPicture src={local} alt="统计图" filename="report.png" /></p>)
  const inline = await screen.findByRole<HTMLImageElement>('img', { name: '统计图' })
  await user.click(inline)
  const viewer = within(screen.getByRole('dialog', { name: '图片预览' }))
  const image = viewer.getByRole('img', { name: '统计图' })
  expect(inline.src).toMatch(/^blob:/)
  expect(image).toHaveAttribute('src', inline.src)
  await user.click(viewer.getByRole('button', { name: '放大' }))
  expect(viewer.getByText('125%')).toBeVisible()
  fireEvent.wheel(image, { deltaY: 100 })
  expect(viewer.getByText('100%')).toBeVisible()
  await user.click(viewer.getByRole('button', { name: '缩小' }))
  expect(viewer.getByText('80%')).toBeVisible()
  const save = viewer.getByRole('link', { name: '保存原图' })
  expect(save).toHaveAttribute('href', inline.src)
  expect(save).toHaveAttribute('download', 'report.png')
  await user.click(viewer.getByRole('button', { name: '关闭' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(inline).toHaveFocus()
})

it('opens an embedded SVG by keyboard and cancels only its preview, not the session reader', async () => {
  const user = userEvent.setup()
  const svg = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script></svg>')}`
  render(<dialog open aria-label="会话" onCancel={event => { event.currentTarget.close() }}>
    <p><ConversationPicture src={svg} alt="流程图" /></p>
  </dialog>)
  await user.tab()
  await user.keyboard('{Enter}')
  const preview = screen.getByRole('dialog', { name: '图片预览' })
  expect(within(preview).getByRole('img', { name: '流程图' })).toHaveAttribute('src', svg)
  expect(preview.querySelector('svg, script')).toBeNull()
  const download = within(preview).getByRole('link', { name: '保存原图' })
  expect(download).toHaveAttribute('download')
  expect(download).toHaveAttribute('href', svg)
  fireEvent(preview, new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog', { name: '图片预览' })).toBeNull()
  expect(screen.getByRole('dialog', { name: '会话' })).toBeVisible()
})

it('offers the external original in a separate tab without sending a referrer or promising a download', async () => {
  const user = userEvent.setup()
  const src = 'https://example.org/chart.png'
  render(<ConversationPicture remote src={src} alt="外部图表" />)
  await user.click(screen.getByRole('img'))
  const viewer = within(screen.getByRole('dialog', { name: '图片预览' }))
  expect(viewer.getByRole('img')).toHaveAttribute('referrerpolicy', 'no-referrer')
  const original = viewer.getByRole('link', { name: '打开原图' })
  expect(original).toHaveAttribute('href', src)
  expect(original).toHaveAttribute('target', '_blank')
  expect(original).toHaveAttribute('rel', expect.stringContaining('noreferrer'))
  expect(original).not.toHaveAttribute('download')
})

it('lets the reader reset a touch pan and stops moving the image after the gesture is cancelled', async () => {
  const user = userEvent.setup()
  localFile()
  render(<ConversationPicture src={local} alt="统计图" />)
  await user.click(await screen.findByRole('img'))
  const viewer = within(screen.getByRole('dialog', { name: '图片预览' }))
  const image = viewer.getByRole('img')
  const reset = viewer.getByRole('button', { name: '重置' })
  const touch = { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 80 }
  fireEvent.pointerDown(image, touch)
  fireEvent.pointerMove(image, { ...touch, clientX: 40 })
  fireEvent.pointerCancel(image, touch)
  expect(reset).toBeEnabled()
  await user.click(reset)
  fireEvent.pointerMove(image, { ...touch, clientX: 20 })
  expect(reset).toBeDisabled()
})
