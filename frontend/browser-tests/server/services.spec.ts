import { apiRequest, openApp } from '../support/auth'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startServer } from '../support/support'
import { clickMainTab } from '../support/ui'

test('Service preserves CMD timeout on start and stop and reports real batch errors', async ({ page }) => {
  const server = await startServer({ safeShutdown: true })
  try {
    for (const action of ['start', 'stop']) {
      writeFileSync(path.join(server.cwd, `${action}.bat`),
        `@echo off\r\necho ${action}>>actions.txt\r\ntimeout /t 0 /nobreak >nul\r\n`)
    }
    const created = await apiRequest(page.request, 'POST', `${server.baseURL}/api/services`, { data: {
      name: 'Batch', description: '', workingDirectory: server.cwd, useProxy: false, startCommand: 'start.bat',
      stopCommand: 'stop.bat', urlMode: 'none', urls: [], urlCommand: '', urlPattern: '',
    } })
    expect(created.ok()).toBe(true)
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'service')
    const card = page.getByRole('article', { name: 'Batch' })
    page.on('dialog', dialog => void dialog.accept())
    for (const label of ['启动', '停止']) {
      await card.getByRole('button', { name: label }).click()
      const feedback = page.getByRole('status').filter({ hasText: `Batch：${label}` })
      await expect(feedback).toBeVisible()
      expect.soft(await feedback.textContent()).toBe(`Batch：${label}操作已完成。`)
    }
    expect(readFileSync(path.join(server.cwd, 'actions.txt'), 'ascii').trim().split(/\r?\n/)).toEqual(['start', 'stop'])
    writeFileSync(path.join(server.cwd, 'start.bat'), '@echo off\r\necho private-output 1>&2\r\nexit /b 17\r\n')
    await card.getByRole('button', { name: '启动' }).click()
    const alert = page.getByRole('alert')
    await expect(alert).toContainText('命令退出码：17')
    await expect(alert).not.toContainText('private-output')
  } finally {
    await server.cleanup()
  }
})

test('Service saves proxy opt-in across desktop and mobile and reports a missing proxy', async ({ page, browser }) => {
  const server = await startServer({ safeShutdown: true })
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'service')
    await page.getByRole('button', { name: '新增服务' }).click()
    const form = page.getByRole('dialog', { name: '新增服务' })
    await form.getByLabel('服务名称').fill('Proxy preview')
    await form.getByLabel('工作目录').fill(server.cwd)
    const proxy = form.getByRole('checkbox', { name: '使用代理' })
    await expect(proxy).not.toBeChecked()
    await proxy.check()
    await form.getByLabel('启动命令').fill('echo started')
    await form.getByRole('button', { name: '保存' }).click()
    const desktopCard = page.getByRole('article', { name: 'Proxy preview' })
    const started = page.waitForResponse(/\/api\/services\/[^/]+\/start$/)
    await desktopCard.getByRole('button', { name: '启动' }).click()
    const response = await started
    expect(response.status()).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'service-proxy' })
    await expect(page.getByRole('alert')).toHaveText('Proxy preview · 启动：请先配置 core.server.proxy 或取消勾选「使用代理」。')

    await openApp(mobile, server.baseURL)
    await clickMainTab(mobile, 'service', true)
    const more = mobile.getByRole('button', { name: '更多操作', exact: true })
    const add = mobile.getByRole('button', { name: '新增服务' })
    await expect(add).toBeHidden()
    await more.tap()
    await add.tap()
    const create = mobile.getByRole('dialog', { name: '新增服务' })
    await create.getByRole('button', { name: '取消' }).tap()
    await expect(create).toBeHidden()
    await more.tap()
    await mobile.getByRole('button', { name: '关闭主机…' }).tap()
    await expect(mobile.getByRole('heading', { name: '确认关闭主机？' })).toBeVisible()
    await mobile.getByTestId('shutdown-back').tap()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    const phoneCard = mobile.getByRole('article', { name: 'Proxy preview' })
    await phoneCard.getByRole('button', { name: '编辑' }).tap()
    const editor = mobile.getByRole('dialog', { name: '编辑服务' })
    const savedProxy = editor.getByRole('checkbox', { name: '使用代理' })
    await expect(savedProxy).toBeChecked()
    await savedProxy.tap()
    await expect(savedProxy).not.toBeChecked()
    await editor.getByRole('button', { name: '保存' }).tap()
    await expect(editor).toBeHidden()
    const phoneSwitch = phoneCard.getByRole('switch', { name: /使用代理/ })
    const desktopSwitch = desktopCard.getByRole('switch', { name: /使用代理/ })
    await expect(phoneSwitch).not.toBeChecked()
    await phoneSwitch.tap()
    await expect(desktopSwitch).toBeChecked()
    await desktopSwitch.click()
    await expect(phoneSwitch).not.toBeChecked()
    await phoneCard.getByRole('button', { name: '启动' }).tap()
    await expect(mobile.getByText('Proxy preview：启动操作已完成。')).toBeVisible()
  } finally {
    await mobile.close()
    await server.cleanup()
  }
})

test('Service previews the deduplicated local destination and opens the complete URL on mobile', async ({ browser }) => {
  const server = await startServer({ safeShutdown: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    const { port } = new URL(server.baseURL)
    const path = '/api/config/mode?token=fixture#section'
    const created = await apiRequest(page.request, 'POST', `${server.baseURL}/api/services`, { data: {
      name: 'Streaming', description: '', workingDirectory: server.cwd, useProxy: false, startCommand: 'echo started',
      stopCommand: '', urlMode: 'fixed', urls: ['my-streaming.local', 'localhost'].map(host => `http://${host}:${port}${path}`),
      urlCommand: '', urlPattern: '',
    } })
    expect(created.ok()).toBe(true)
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'service', true)
    const card = page.getByRole('article', { name: 'Streaming' })
    const preview = card.getByRole('button', { name: '预览网址' })
    await preview.tap()
    const choices = card.getByRole('group', { name: '选择网页' })
    await expect(choices).toContainText(`http://127.0.0.1:${port}/api/config/mode?token=***`)
    await expect(choices.getByRole('button', { name: /^地址 / })).toHaveCount(1)
    await expect(choices).not.toContainText('fixture')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await preview.tap()
    await expect(choices).toBeHidden()
    const opened = page.waitForEvent('popup')
    await card.getByRole('button', { name: '打开' }).tap()
    const tab = await opened
    await expect(tab).toHaveURL(`http://127.0.0.1:${port}${path}`)
    await tab.close()
  } finally {
    await page.close()
    await server.cleanup()
  }
})

test('Service shares owned descendants across desktop and mobile without exposing generated login links', async ({ page, browser }) => {
  const server = await startServer({ safeShutdown: true })
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'service')
    await page.getByRole('button', { name: '新增服务' }).click()
    const form = page.getByRole('dialog', { name: '新增服务' })
    await form.getByLabel('服务名称').fill('Local preview')
    await form.getByLabel('工作目录').fill(server.cwd)
    await form.getByLabel('启动命令').fill('node -e "setInterval(()=>{},10000)"')
    await form.getByLabel('地址来源').selectOption('command')
    await form.getByLabel('获取链接命令').fill(`echo Open ${server.baseURL}/api/config/mode#fixture-link`)
    await form.getByRole('button', { name: '保存' }).click()
    const desktopCard = page.getByRole('article', { name: 'Local preview' })
    await expect(desktopCard.getByText('未托管')).toBeVisible()
    await openApp(mobile, server.baseURL)
    await clickMainTab(mobile, 'service', true)
    const phoneCard = mobile.getByRole('article', { name: 'Local preview' })
    await expect(phoneCard).toBeVisible()
    const actionPositions = () => Promise.all(['启动', '停止', '获取网址'].map(name =>
      phoneCard.getByRole('button', { name, exact: true }).boundingBox()))
    const before = await actionPositions()
    await desktopCard.getByRole('button', { name: '启动' }).click()
    await expect(phoneCard.getByText('托管中')).toBeVisible()
    await expect(phoneCard.getByRole('button', { name: '删除' })).toBeDisabled()
    await expect(phoneCard.getByRole('button', { name: '启动' })).toBeDisabled()
    expect(await actionPositions()).toEqual(before)
    await expect(phoneCard.getByRole('switch')).toHaveCount(0)
    await expect(phoneCard.getByText('已关闭')).toBeVisible()
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await phoneCard.getByRole('button', { name: '编辑' }).tap()
    const editor = mobile.getByRole('dialog', { name: '编辑服务' })
    await expect(editor.getByLabel('启动命令')).toBeDisabled()
    await expect(editor.getByText('已关闭')).toBeVisible()
    await editor.getByLabel('服务说明').fill('来自手机')
    await editor.getByRole('button', { name: '保存' }).tap()
    await expect(desktopCard.getByText('来自手机')).toBeVisible()
    await desktopCard.getByRole('button', { name: '获取网址' }).click()
    const choices = desktopCard.getByRole('group', { name: '选择网页' })
    await expect(choices).toContainText(server.baseURL)
    await expect(choices).not.toContainText('fixture-link')
    await expect(phoneCard.getByRole('group', { name: '选择网页' })).toHaveCount(0)
    const opened = page.waitForEvent('popup')
    await choices.getByRole('button', { name: /^地址 1/ }).click()
    const tab = await opened
    await expect(tab).toHaveURL(`${server.baseURL}/api/config/mode#fixture-link`)
    await tab.close()
    await phoneCard.getByRole('button', { name: '停止' }).tap()
    await expect(desktopCard.getByText('未托管')).toBeVisible()
    await expect(phoneCard.getByRole('button', { name: '停止' })).toBeDisabled()
    page.once('dialog', dialog => void dialog.accept())
    await desktopCard.getByRole('button', { name: '删除' }).click()
    await expect(phoneCard).toHaveCount(0)
  } finally {
    await mobile.close()
    await server.cleanup()
  }
})
