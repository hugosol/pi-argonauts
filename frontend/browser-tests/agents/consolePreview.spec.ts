import { openApp } from '../support/auth'
import { expect, test } from '@playwright/test'
import { startServer } from '../support/support'
import { clickMainTab } from '../support/ui'
import { withPreviewSample } from './previewSample'

test('Console previews HTML on demand, renders SVG without loading resources and copies code', async ({ page }) => {
  const server = await startServer()
  try {
    await withPreviewSample(page, async (text, verify) => {
      const agents = '/api/agents/console'
      const agent = { agentId: 'preview', runId: 'preview-run', name: '预览示例', conversationId: 1,
        model: 'fixture/mechanical', dockId: 'preview', thinking: 'off', status: 'ready' }
      const messages = [{ entryId: 1, role: 'user', text }, { entryId: 2, role: 'assistant', text }]
      await page.route(url => url.pathname === agents, route => route.fulfill({ json: { agents: [agent] } }))
      await page.route(url => url.pathname === agents + '/history/preview', route => route.fulfill({
        json: { ...agent, messages, transcriptConversationId: 1, tools: [] },
      }))
      const snapshot = { ...agent, focusedConversationId: 1, messages, working: false }
      await page.route(url => url.pathname === agents + '/events', route => route.fulfill({
        contentType: 'text/event-stream', body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
      }))
      await openApp(page, server.baseURL)
      await clickMainTab(page, 'console')
      const body = page.getByRole('list', { name: '对话正文' })
      const user = body.getByRole('listitem', { name: '用户', exact: true })
      await expect(user).toBeVisible()
      expect(await user.textContent()).toBe(text)
      await expect(user.locator('iframe, pre, img')).toHaveCount(0)
      await verify(body.getByRole('listitem', { name: '助手', exact: true }))
    })
  } finally {
    await server.cleanup()
  }
})
