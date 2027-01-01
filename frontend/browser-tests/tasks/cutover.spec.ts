import { apiRequest, openApp } from '../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startServer } from '../support/support'
import { clickMainTab, expectDialogInsideViewport, expectLaunchViewer, expectNoHorizontalOverflow, jsonPost, openAgentOptions } from '../support/ui'

test('Cutover 跨设备预填但不重置草稿，关闭后恢复 Task，模型按当前目录解析', async ({ page, request }, info) => {
  const server = await startServer({ herdr: {} })
  try {
    const { baseURL, metadataFile } = server
    const dock = 'test/cutover'
    const directory = path.join(path.dirname(metadataFile), 'cutover-dock')
    fs.mkdirSync(directory)
    await jsonPost(baseURL, '/api/docks', { id: dock, path: directory })
    const saved = await jsonPost(baseURL, '/api/tasks', {
      name: '检查文档', harness: 'omp', model: 'default', thinking: 'default', defaultDock: dock, prompt: '检查文档',
    })
    await openApp(page, baseURL)
    await clickMainTab(page, 'task')
    const cutover = page.getByTestId('task-cutover-open')
    await cutover.click()
    const settings = page.getByTestId('task-cutover-dialog')
    const model = settings.getByTestId('task-cutover-model')
    const thinking = settings.getByTestId('task-cutover-thinking')
    await model.selectOption('deepseek-flash')
    await expect(thinking.locator('option[value="max"]')).toHaveCount(0)
    await thinking.selectOption('high')
    await page.screenshot({ path: info.outputPath('settings.png') })
    await settings.getByTestId('task-cutover-save').click()
    await expect(cutover).toContainText('DeepSeek-Flash')
    await expect(cutover).toContainText('high')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('status').filter({ hasText: /Cutover.*DeepSeek-Flash.*high/ })).toBeVisible()
    await expect(cutover).toBeHidden()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: info.outputPath('enabled-mobile.png') })
    await page.getByRole('button', { name: '更多操作', exact: true }).click()
    await cutover.click()
    await expect(model).toHaveValue('deepseek-flash')
    await expectDialogInsideViewport(settings)
    await settings.getByTestId('task-cutover-cancel').click()
    await page.setViewportSize({ width: 1280, height: 900 })

    const launch = page.getByTestId('task-launch-agent')
    const dialog = page.getByTestId('agent-launch-dialog')
    await launch.click()
    await openAgentOptions(dialog)
    await expect(dialog.getByTestId('agent-model')).toHaveValue('deepseek-flash')
    await expect(dialog.getByTestId('agent-thinking')).toHaveValue('high')
    await dialog.getByTestId('agent-thinking').selectOption('low')
    const changed = await apiRequest(request, 'PUT', `${baseURL}/api/settings/model-cutover`, {
      data: { enabled: true, model: 'gpt-6.3-astra', thinking: 'medium' },
    })
    expect(changed.ok()).toBe(true)
    await dialog.getByTestId('agent-launch-submit').click()
    await expectLaunchViewer(page, { harness: 'omp', receiver: server })
    await clickMainTab(page, 'task')

    const source = fs.readFileSync(metadataFile, 'utf8')
    fs.writeFileSync(metadataFile, source.replace('openai-codex/gpt-6.3-astra', 'new-provider/updated-astra'))
    await launch.click()
    await openAgentOptions(dialog)
    await expect(dialog.getByTestId('agent-model')).toHaveValue('gpt-6.3-astra')
    await expect(dialog.getByTestId('agent-thinking')).toHaveValue('medium')
    await dialog.getByTestId('agent-launch-submit').click()
    await expectLaunchViewer(page, { harness: 'omp', receiver: server })
    const starts = server.herdrCalls().filter(call => call.kind === 'agent_start')
    expect(starts.map(call => (call.args as string[]).slice(0, 4))).toEqual([
      ['--model', 'deepseek/deepseek-flash', '--thinking', 'low'],
      ['--model', 'new-provider/updated-astra', '--thinking', 'medium'],
    ])
    await clickMainTab(page, 'task')

    fs.writeFileSync(metadataFile, source.replace(/(id = 'gpt-6\.3-astra'[^]*?pi-durable = )\[[^\]]*\]/, "$1['low']"))
    await launch.click()
    await expect(dialog.getByRole('alert')).toContainText('Cutover')
    await expect(dialog.getByTestId('agent-launch-submit')).toBeDisabled()
    await dialog.getByTestId('agent-thinking').selectOption('low')
    await expect(dialog.getByTestId('agent-launch-submit')).toBeEnabled()
    await dialog.getByTestId('agent-launch-close').click()
    await cutover.click()
    await expect(settings.getByRole('alert')).toContainText('gpt-6.3-astra')
    await expect(model).toHaveValue('gpt-6.3-astra')
    await settings.getByTestId('task-cutover-disable').click()
    await expect(settings).toBeHidden()
    await launch.click()
    await openAgentOptions(dialog)
    await expect(dialog.getByTestId('agent-model')).toHaveValue('default')
    expect((await server.getTasks()).tasks).toEqual(saved.tasks)
  } finally {
    await server.cleanup()
  }
})
