import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { fetchApi, openApp } from '../support/auth'
import { startServer, writeSuite } from '../support/support'
import { activate, expectNoHorizontalOverflow, openAgentOptions, selectAgentOption } from '../support/ui'

for (const touch of [false, true]) {
  test.describe(touch ? '掌机' : '桌面', () => {
    test.use({ hasTouch: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1360, height: 840 } })
    test('换关卡沿用所选内置景观，切换 Suite 只更新角色', async ({ page }, info) => {
      const server = await startServer({ safeShutdown: true, taskBackgrounds: true })
      try {
        for (const [id, name, icon] of [['review', '代码卫士', 'heavy-knight'], ['design', '交互设计', 'mage']]) {
          const directory = writeSuite(server, { id, name, harness: 'omp' })
          const file = path.join(directory, 'suite.json')
          fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), icon }))
        }
        const tasks = [
          ['plains', '需求分析'], ['fortress', '代码审查'], ['valley', '功能开发'], ['forest', '修复缺陷'],
          ['harbor', '回归测试'], ['city', '整理文档'], ['snow', '依赖巡检'], ['desert', '发布检查'],
        ].map(([id, name], i) => ({
          id, name, harness: 'omp', taskType: 'normal', model: 'gpt-6.1-sol', thinking: 'high',
          skill: null, group: i < 4 ? '日常开发' : '维护工作', prompt: '请审查项目中的变更，关注正确性与边界条件。',
          defaultDock: 'test/pi-argonauts', suite: i === 1 ? 'review' : null, cardStyle: { front: id },
        }))
        fs.writeFileSync(server.storageFile, JSON.stringify({ tasks }))
        await server.restart()
        const dock = await fetchApi(`${server.baseURL}/api/docks`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'test/pi-argonauts', path: server.cwd }) })
        expect(dock.ok).toBe(true)
        await openApp(page, server.baseURL)
        const card = page.locator('[data-task-id="fortress"]')
        await expect(card.getByTestId('task-launch-agent')).toBeVisible()
        await expectNoHorizontalOverflow(page)
        await page.screenshot({ path: info.outputPath('chapters.png') })
        await activate(card.getByTestId('task-launch-agent'), touch)
        const dialog = page.getByTestId('agent-launch-dialog')
        await expect(dialog.locator('[data-landscape="fortress"]')).toBeVisible()
        await expect(dialog.locator('[data-state="ready"]')).toBeVisible()
        await expect(dialog.locator('[data-host="omp"].suite-unit:visible')).toHaveCount(1)
        await expectNoHorizontalOverflow(page)
        await page.screenshot({ path: info.outputPath('launch.png') })
        await openAgentOptions(dialog)
        const role = dialog.locator('.suite-unit:visible .unit-sprite')
        const knight = await role.getAttribute('d')
        const suite = dialog.getByTestId('agent-suite')
        await suite.selectOption('design')
        await expect(role).not.toHaveAttribute('d', knight!)
        await expect(dialog.locator('[data-landscape="fortress"]')).toBeVisible()
        await suite.selectOption('')
        await expect(role).toHaveCount(0)
        await selectAgentOption(dialog.getByTestId('task'), 'harbor', touch)
        await expect(dialog.locator('[data-landscape="harbor"]')).toBeAttached()
        await activate(dialog.getByTestId('agent-launch-close'), touch)
        if (touch) await card.getByRole('button', { name: '更多操作：代码审查' }).tap()
        else await card.hover()
        await activate((touch ? page.getByRole('dialog', { name: 'Task 操作' }) : card).getByTestId('task-edit'), touch)
        await expect(page.getByTestId('task-name')).toHaveValue('代码审查')
        await expectNoHorizontalOverflow(page)
        await page.screenshot({ path: info.outputPath('editor.png') })
        await activate(page.getByTestId('task-cancel'), touch)
      } finally {
        await server.cleanup()
      }
    })
  })
}
