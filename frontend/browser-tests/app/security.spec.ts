import { expect, test, type Page } from '@playwright/test'
import { loginLink } from '../support/auth'
import { startServer } from '../support/support'
import { clickMainTab } from '../support/ui'

// Enter the link in the real page without putting a secret in a Playwright goto step.
async function followLink(page: Page, link: string) {
  if (!link.startsWith(`${new URL(page.url()).origin}/#login=`)) throw new Error('Expected a local sign-in link')
  await page.evaluate(url => location.assign(url), link)
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
  expect(new URL(page.url()).hash === '').toBe(true)
}

test('security gates access, authorizes a browser, manages API Tokens and logs out', async ({ page, browser }) => {
  const server = await startServer()
  const status = async (path: string, authorization?: string) => {
    const response = await fetch(server.baseURL + path, {
      headers: authorization ? { authorization } : {}, redirect: 'error',
    })
    await response.body?.cancel()
    return response.status
  }
  try {
    const gate = page.getByRole('heading', { name: '登录 Pi-Argonauts' })
    await page.goto(server.baseURL)
    await expect(gate).toBeVisible()
    await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0)
    expect(await status('/api/tasks')).toBe(401)
    expect(await status('/api/config/source')).toBe(401)

    const me = page.waitForResponse(`${server.baseURL}/api/security/me`)
    await followLink(page, await loginLink(server.baseURL))
    const bearer = await (await me).request().headerValue('authorization')
    if (!bearer?.startsWith('Bearer web_')) throw new Error('Missing browser Authorization header')
    expect(await status('/api/tasks', bearer)).toBe(200)

    const origin = server.baseURL
    await server.restart()
    expect(server.baseURL).toBe(origin)
    const restored = page.waitForResponse(`${origin}/api/security/me`)
    await page.reload()
    const identity = await restored
    expect(identity.status()).toBe(200)
    expect(await identity.request().headerValue('authorization') === bearer).toBe(true)
    await clickMainTab(page, 'security')
    await expect(page.getByText('当前登录', { exact: true })).toBeVisible()

    await page.getByRole('textbox', { name: 'Token 名称' }).fill('browser-smoke')
    await page.getByRole('button', { name: '签发 API Token' }).click()
    const issued = page.locator('code[aria-label="主界面 API Token"]')
    const token = `Bearer ${await issued.innerText()}`
    expect(await status('/api/tasks', token)).toBe(200)
    expect(await status('/api/security/credentials', token)).toBe(403)
    await page.getByRole('button', { name: '关闭主界面 API Token' }).click()
    const revoke = page.getByRole('button', { name: '撤销 browser-smoke' })
    page.once('dialog', dialog => dialog.accept())
    await revoke.click()
    await expect(revoke).toHaveCount(0)
    expect(await status('/api/tasks', token)).toBe(401)

    await page.getByRole('button', { name: '生成本机登录链接' }).click()
    const link = await page.locator('code[aria-label="一次性登录链接"]').innerText()
    const other = await browser.newPage()
    try {
      await other.goto(server.baseURL)
      await expect(other.getByRole('heading', { name: '登录 Pi-Argonauts' })).toBeVisible()
      await followLink(other, link)
      await page.getByRole('button', { name: '退出当前登录' }).click()
      await expect(gate).toBeVisible()
      expect(await status('/api/tasks', bearer)).toBe(401)
      await page.reload()
      await expect(gate).toBeVisible()
      await page.evaluate(url => location.assign(url), link)
      await expect(page.getByRole('alert')).toContainText('已使用')
      await expect(gate).toBeVisible()
      const stream = other.waitForResponse(`${origin}/api/sessions/events`)
      await other.reload()
      await expect(other.getByRole('navigation', { name: '主导航' })).toBeVisible()
      const live = await stream
      expect(live.status()).toBe(200)
      const otherBearer = await live.request().headerValue('authorization')
      if (!otherBearer) throw new Error('Missing event stream Authorization header')

      // The independent browser must return to the gate without any refresh or user action.
      await followLink(page, await loginLink(origin))
      await clickMainTab(page, 'security')
      page.once('dialog', dialog => dialog.accept())
      await page.getByRole('button', { name: '撤销全部浏览器登录' }).click()
      await expect(gate).toBeVisible()
      await expect(other.getByRole('heading', { name: '登录 Pi-Argonauts' })).toBeVisible()
      expect(await status('/api/tasks', otherBearer)).toBe(401)
    } finally { await other.close() }
  } finally { await server.cleanup() }
})
