import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { startServer, writeBrick } from '../support/support'
import { clickMainTab } from '../support/ui'

const args = ['-e', 'process.stdout.write("first\\n  second\\n"); process.stderr.write("notice\\n")']
const declaration = `
[features.node.executable]
type = 'file'
entry = '${process.execPath}'
check_params = ${JSON.stringify(args)}
`

for (const mode of ['normal', 'config-only']) {
  test(`Config checks dependencies only on request and shares both streams without a pattern (${mode})`, async ({ page }, info) => {
    const configOnly = mode === 'config-only'
    const server = await startServer({
      separateCwd: true, nodePath: configOnly ? './missing/node.exe' : process.execPath,
      firstRunSetup: `[core.alpha.executable]\ntype = 'file'\nentry = './missing/other-name.exe'\n${configOnly ? declaration : ''}`,
    })
    try {
      if (!configOnly) {
        const brick = writeBrick(server, 'inspect', { name: 'Inspect' })
        fs.writeFileSync(path.join(brick, 'setup.toml'), declaration)
        const broken = writeBrick(server, 'broken', { name: 'Broken', skills: ['tools'] })
        fs.writeFileSync(path.join(broken, 'setup.toml'), '[features.invalid')
        await server.restart()
      }
      const local = fs.readFileSync(server.localConfigPath)
      const environment = `${server.baseURL}/api/config/environment`
      const checks: unknown[] = []
      page.context().on('request', request => {
        if (request.url() === `${environment}/check`) checks.push(request.postDataJSON())
      })
      async function open(target: Page) {
        await target.goto(server.baseURL)
        if (!configOnly) await clickMainTab(target, 'config')
        const panel = target.getByRole('region', { name: '环境依赖' })
        await expect(panel.getByText('尚未检测')).toBeVisible()
        return panel
      }
      const panel = await open(page)
      const list = panel.getByRole('group', { name: '依赖清单' })
      const node = list.getByRole('group', { name: 'core.node', exact: true })
      const entry = list.getByRole('group', { name: 'core.alpha', exact: true })
      const row = list.getByRole('group', { name: 'features.node', exact: true })
      const marker = node.getByRole('img', { name: '启动必需' })
      const names = list.getByRole('group', { name: /^(core|features)\./ }).locator('summary code')
      await expect(names).toHaveText(['node', 'alpha', 'node'])
      await expect(marker).toBeVisible()
      await expect(marker).toHaveText('*')
      await expect(node.getByRole('img', { name: '用命令验证' })).toHaveAttribute('title', '用命令验证')
      await expect(entry.getByRole('img', { name: '仅检查入口' })).toHaveAttribute('title', '仅检查入口')
      await expect(row.getByRole('img', { name: '启动必需' })).toHaveCount(0)
      await expect(list.getByText('启动必需')).toBeVisible()
      await expect(list.getByText('用命令验证', { exact: true })).toBeVisible()
      await expect(list.getByText('仅检查入口', { exact: true })).toBeVisible()
      await list.screenshot({ path: info.outputPath('dependency-marks.png'), animations: 'disabled' })
      await node.locator('summary').click()
      await expect(node.getByText('验证方式')).toBeVisible()
      await expect(node.getByText('Pi-Argonauts', { exact: true })).toBeVisible()
      await node.locator('summary').click()
      await expect(row.getByText('未检测', { exact: true })).toBeVisible()
      const parameters = row.getByText(JSON.stringify(args), { exact: true })
      await expect(parameters).toBeHidden()
      await row.locator('summary').click()
      await expect(parameters).toBeVisible()
      await expect(row.getByText('声明来源')).toBeVisible()
      await expect(row.getByText(configOnly ? 'Pi-Argonauts' : 'Brick · inspect', { exact: true })).toBeVisible()
      await expect(row.getByLabel('标准输出')).toHaveCount(0)
      const observer = await page.context().newPage()
      const other = await open(observer)
      await page.bringToFront()
      const start = page.getByRole('button', { name: '检查依赖', exact: true })
      await expect(start).toHaveCount(1)
      const filter = panel.getByRole('button', { name: '仅看异常' })
      await expect(filter).toHaveAttribute('aria-pressed', 'false')
      const dialog = page.getByRole('dialog', { name: '确认第三方探测命令' })
      if (!configOnly) {
        await start.click()
        await expect(dialog.getByText(JSON.stringify(args), { exact: true })).toBeVisible()
        expect(path.normalize(await dialog.locator('code').first().innerText())).toBe(path.normalize(process.execPath))
        await page.keyboard.press('Escape')
        await expect(dialog).not.toBeVisible()
        await expect(start).toBeFocused()
      }
      const initial = await (await page.request.get(environment)).json()
      expect(initial).toMatchObject({ checkedAt: null, running: false })
      expect(initial.dependencies).toContainEqual(expect.objectContaining({
        key: 'features.node', state: 'unchecked', checkParams: args, expectPattern: null, stdout: '', stderr: '',
        required: false, dependencies: [], sources: [configOnly ? 'builtin' : 'inspect'],
      }))
      expect(initial.dependencies).toContainEqual(expect.objectContaining({
        key: 'core.alpha', checkParams: null, required: false, state: 'unchecked',
      }))
      expect(initial.dependencies).toContainEqual(expect.objectContaining({
        key: 'core.node', checkParams: ['--version'], required: true, dependencies: [], sources: ['builtin'], state: 'unchecked',
      }))
      expect(checks).toEqual([])
      await panel.screenshot({ path: info.outputPath('before-check.png'), animations: 'disabled' })
      await start.click()
      if (!configOnly) await dialog.getByRole('button', { name: '确认并检查' }).click()
      await expect(row.getByText('通过', { exact: true })).toBeVisible()
      await expect(entry.getByText('检测失败', { exact: true })).toBeVisible()
      await expect(node.getByText(configOnly ? '检测失败' : '通过', { exact: true })).toBeVisible()
      await expect(marker).toBeVisible()
      await expect(names).toHaveText(['node', 'alpha', 'node'])
      await expect(row.getByLabel('标准输出')).toBeVisible()
      await expect(row.getByLabel('标准错误')).toBeVisible()
      expect(await row.getByLabel('标准输出').textContent()).toBe('first\n  second\n')
      expect(await row.getByLabel('标准错误').textContent()).toBe('notice\n')
      const completed = await (await page.request.get(environment)).json()
      expect(completed.checkedAt).toBeGreaterThan(0)
      expect(completed.running).toBe(false)
      const timestamp = new Date(completed.checkedAt).toISOString()
      await expect(panel.locator('time')).toHaveAttribute('datetime', timestamp)
      await expect(other.locator('time')).toHaveAttribute('datetime', timestamp)
      await expect(other.getByRole('group', { name: 'features.node' })).toContainText('通过')
      await observer.close()
      if (!configOnly) {
        const bricks = page.getByRole('group', { name: 'Brick 检查' })
        await expect(bricks).toHaveJSProperty('open', true)
        await expect(panel.getByRole('group', { name: 'Brick 检查' })).toHaveCount(0)
        const summary = bricks.locator('summary').filter({ hasText: 'Inspect' })
        const inspect = summary.locator('xpath=ancestor::details[1]')
        await expect(inspect).toHaveJSProperty('open', false)
        await row.locator('summary').click()
        await list.locator('summary').filter({ hasText: /^features\s+\d+$/ }).click()
        await filter.click()
        await expect(entry).toBeVisible()
        await expect(row).toBeHidden()
        const brickFilter = bricks.getByRole('button', { name: '仅看异常' })
        await expect(brickFilter).toHaveAttribute('aria-pressed', 'false')
        await brickFilter.click()
        await expect(summary).toHaveCount(0)
        const broken = bricks.getByRole('group', { name: 'broken', exact: true })
        await broken.locator('summary').click()
        await expect(broken).toContainText('setup.toml')
        await brickFilter.click()
        await expect(summary).toContainText('已知检查项通过')
        await summary.click()
        const jump = inspect.getByRole('button', { name: 'features.node', exact: true })
        await expect(jump.locator('xpath=ancestor::li[1]')).toContainText('通过')
        await expect(inspect).not.toContainText(/core\.(pi|omp)/)
        expect(completed.bricks).toContainEqual(expect.objectContaining({ id: 'inspect', dependencies: ['features.node'], state: 'passed' }))
        expect(completed.bricks).toContainEqual(expect.objectContaining({ id: 'pi-connect-argo' }))
        expect(completed).not.toHaveProperty('suites')
        await bricks.screenshot({ path: info.outputPath('brick-checks.png'), animations: 'disabled' })
        await jump.click()
        await expect(filter).toHaveAttribute('aria-pressed', 'false')
        await expect(brickFilter).toHaveAttribute('aria-pressed', 'false')
        await expect(row.getByLabel('标准输出')).toBeVisible()
        await expect(row.locator('summary')).toBeInViewport()
        await expect(node).toHaveJSProperty('open', false)
        await page.screenshot({ path: info.outputPath('brick-dependency-target.png'), animations: 'disabled' })
        await clickMainTab(page, 'suite')
        await page.getByRole('button', { name: '查看 Brick 清单' }).click()
        await page.getByRole('button', { name: 'Broken · broken', exact: true }).click()
        const detail = page.getByRole('region', { name: 'Brick 详情' })
        await expect(detail.getByText('tools', { exact: true })).toBeVisible()
        const raw = detail.getByRole('region', { name: 'setup.toml' })
        await expect(raw).toContainText('[features.invalid')
        await expect(detail.getByRole('region', { name: 'setup.md' })).toHaveCount(0)
        await expect(detail.getByRole('listitem').filter({ hasText: 'setup.toml' }).first()).toBeVisible()
        await detail.getByRole('button', { name: '检查资源入口' }).click()
        await expect(detail.getByRole('status')).toContainText('setup.toml')
        const fixed = writeBrick(server, 'broken', { name: 'Repaired', skills: ['repaired-skills'] })
        fs.writeFileSync(path.join(fixed, 'setup.toml'), '[features.repaired.config]\nfeatures.repaired.value = "fresh"\n')
        await page.getByRole('button', { name: '重新加载定义' }).click()
        await expect(detail.getByText('repaired-skills', { exact: true })).toBeVisible()
        await expect(raw).toContainText('features.repaired.value')
        await expect(raw).not.toContainText('[features.invalid')
        await expect(detail.getByRole('listitem').filter({ hasText: 'setup.toml' }).first()).toBeVisible()
        await clickMainTab(page, 'config')
        await expect(panel.locator('time')).toHaveAttribute('datetime', timestamp)
      }
      await page.setViewportSize({ width: 320, height: 900 })
      await panel.screenshot({ path: info.outputPath('after-check-mobile.png'), animations: 'disabled' })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
      expect(checks).toEqual([{ confirmation: initial.confirmation }])
      expect(fs.readFileSync(server.localConfigPath)).toEqual(local)
      if (!configOnly) {
        await page.setViewportSize({ width: 1280, height: 900 })
        await server.restart()
        await page.goto(server.baseURL)
        await clickMainTab(page, 'suite')
        await page.getByRole('button', { name: '查看 Brick 清单' }).click()
        await page.getByRole('button', { name: 'Repaired · broken', exact: true }).click()
        const detail = page.getByRole('region', { name: 'Brick 详情' })
        await expect(detail.getByText('未检测', { exact: true })).toBeVisible()
        await expect(detail.getByRole('listitem').filter({ hasText: 'setup.toml' })).toHaveCount(0)
        await clickMainTab(page, 'config')
        const sources = page.getByRole('group', { name: '声明来源' })
        await expect(sources.getByRole('group', { name: 'features.repaired.value' })).toContainText('fresh')
      }
    } finally {
      await server.cleanup()
    }
  })
}
