import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startServer } from '../support/support'

test('Service preserves CMD timeout on start and stop and reports real batch errors', async ({ page }) => {
  const server = await startServer({ safeShutdown: true })
  try {
    for (const action of ['start', 'stop']) {
      writeFileSync(path.join(server.cwd, `${action}.bat`),
        `@echo off\r\necho ${action}>>actions.txt\r\ntimeout /t 0 /nobreak >nul\r\n`)
    }
    const created = await page.request.post(`${server.baseURL}/api/services`, { data: {
      name: 'Batch', description: '', workingDirectory: server.cwd, useProxy: false, startCommand: 'start.bat',
      stopCommand: 'stop.bat', urlMode: 'none', urls: [], urlCommand: '', urlPattern: '',
    } })
    expect(created.ok()).toBe(true)
    await page.goto(server.baseURL)
    await page.getByTestId('tab-service').click()
    const card = page.getByRole('article', { name: 'Batch' })
    page.on('dialog', dialog => void dialog.accept())
    for (const label of ['启动', '停止']) {
      await card.getByRole('button', { name: label }).click()
      const feedback = card.getByText(new RegExp(`^${label}(：|操作已完成)`))
      await expect(feedback).toBeVisible()
      expect.soft(await feedback.textContent()).toBe(`${label}操作已完成。`)
    }
    expect(readFileSync(path.join(server.cwd, 'actions.txt'), 'ascii').trim().split(/\r?\n/)).toEqual(['start', 'stop'])
    writeFileSync(path.join(server.cwd, 'start.bat'), '@echo off\r\necho private-output 1>&2\r\nexit /b 17\r\n')
    await card.getByRole('button', { name: '启动' }).click()
    const alert = card.getByRole('alert')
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
    await page.goto(server.baseURL)
    await page.getByTestId('tab-service').click()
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
    await expect(desktopCard.getByRole('alert')).toHaveText('启动：请先配置 core.server.proxy 或取消勾选「使用代理」。')

    await mobile.goto(server.baseURL)
    await mobile.getByRole('button', { name: '展开导航' }).tap()
    await mobile.getByRole('tab', { name: 'service', exact: true }).tap()
    const phoneCard = mobile.getByRole('article', { name: 'Proxy preview' })
    await phoneCard.getByRole('button', { name: '编辑' }).tap()
    const editor = mobile.getByRole('dialog', { name: '编辑服务' })
    const savedProxy = editor.getByRole('checkbox', { name: '使用代理' })
    await expect(savedProxy).toBeChecked()
    await savedProxy.tap()
    await expect(savedProxy).not.toBeChecked()
    await editor.getByRole('button', { name: '保存' }).tap()
    await expect(editor).toBeHidden()
    await phoneCard.getByRole('button', { name: '启动' }).tap()
    await expect(phoneCard.getByText('启动操作已完成。')).toBeVisible()
  } finally {
    await mobile.close()
    await server.cleanup()
  }
})

test('Service shares owned descendants across desktop and mobile without exposing generated login links', async ({ page, browser }) => {
  const server = await startServer({ safeShutdown: true })
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    await page.goto(server.baseURL)
    await page.getByTestId('tab-service').click()
    await page.getByRole('button', { name: '新增服务' }).click()
    const form = page.getByRole('dialog', { name: '新增服务' })
    await form.getByLabel('服务名称').fill('Local preview')
    await form.getByLabel('工作目录').fill(server.cwd)
    await form.getByLabel('启动命令').fill('node -e "setInterval(()=>{},10000)"')
    await form.getByLabel('地址来源').selectOption('command')
    await form.getByLabel('获取链接命令').fill(`echo Open ${server.baseURL}/api/config/mode#fixture-link`)
    await form.getByRole('button', { name: '保存' }).click()
    const desktopCard = page.getByRole('article', { name: 'Local preview' })
    await expect(desktopCard.getByText('未管理')).toBeVisible()
    await mobile.goto(server.baseURL)
    await mobile.getByRole('button', { name: '展开导航' }).tap()
    await mobile.getByRole('tab', { name: 'service', exact: true }).tap()
    const phoneCard = mobile.getByRole('article', { name: 'Local preview' })
    await expect(phoneCard).toBeVisible()
    await desktopCard.getByRole('button', { name: '启动' }).click()
    await expect(phoneCard.getByText('管理中')).toBeVisible()
    await expect(phoneCard.getByRole('button', { name: '删除' })).toBeDisabled()
    await expect(phoneCard.getByRole('button', { name: '启动' })).toBeDisabled()
    await phoneCard.getByRole('button', { name: '编辑' }).tap()
    const editor = mobile.getByRole('dialog', { name: '编辑服务' })
    await expect(editor.getByLabel('启动命令')).toBeDisabled()
    await expect(editor.getByRole('checkbox', { name: '使用代理' })).toBeDisabled()
    await editor.getByLabel('服务说明').fill('来自手机')
    await editor.getByRole('button', { name: '保存' }).tap()
    await expect(desktopCard.getByText('来自手机')).toBeVisible()
    const opened = page.waitForEvent('popup')
    await desktopCard.getByRole('button', { name: '打开网页' }).click()
    const tab = await opened
    await expect(tab).toHaveURL(`${server.baseURL}/api/config/mode#fixture-link`)
    await tab.close()
    await phoneCard.getByRole('button', { name: '停止' }).tap()
    await expect(desktopCard.getByText('未管理')).toBeVisible()
    await expect(phoneCard.getByRole('button', { name: '停止' })).toBeDisabled()
    page.once('dialog', dialog => void dialog.accept())
    await desktopCard.getByRole('button', { name: '删除' }).click()
    await expect(phoneCard).toHaveCount(0)
  } finally {
    await mobile.close()
    await server.cleanup()
  }
})
