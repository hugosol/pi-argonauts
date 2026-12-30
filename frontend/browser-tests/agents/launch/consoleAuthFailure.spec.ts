import { openApp } from '../../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { startServer } from '../../support/support'
import { clickMainTab, jsonPost, selectAgentOption, dockRowFor } from '../../support/ui'

test('console:auth_errors shows a real structured authentication refusal in the launch dialog', async ({ page }, testInfo) => {
  const server = await startServer()
  const secret = 'owned-browser-auth-sentinel'
  try {
    const directory = path.dirname(server.localConfigPath)
    fs.writeFileSync(path.join(directory, 'auth.json'), JSON.stringify({ unrelated: { type: 'api_key', key: secret } }))
    fs.writeFileSync(path.join(directory, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: `${server.baseURL}/unavailable-model-api`, api: 'openai-completions', models: [{ id: 'mechanical' }],
    } } }))
    const project = fileURLToPath(new URL('../../../../', import.meta.url))
    fs.appendFileSync(server.localConfigPath, `project = ${JSON.stringify(project)}\n[core.agent.pi-durable]\nauth_file = 'auth.json'\n`)
    fs.writeFileSync(server.metadataFile, fs.readFileSync(server.metadataFile, 'utf8')
      .replace('openai-codex/gpt-6.2-sol', 'fixture/mechanical'))
    await server.restart()
    const dock = 'owned-auth-errors'
    await jsonPost(server.baseURL, '/api/docks', { id: dock, path: directory })
    await jsonPost(server.baseURL, '/api/tasks', {
      name: 'Auth feedback', harness: 'pi-durable', model: 'gpt-6.2-sol', thinking: 'medium', skill: null, prompt: '',
    })
    const { tasks } = await server.getTasks()
    const task = tasks.find(entry => entry.name === 'Auth feedback')!

    await openApp(page, server.baseURL)
    await clickMainTab(page, 'dock')
    await dockRowFor(page, dock).getByTestId('dock-launch-agent').click()
    const dialog = page.getByTestId('agent-launch-dialog')
    await selectAgentOption(dialog.getByTestId('task'), task.id)
    const submission = page.waitForResponse(response => response.url() === `${server.baseURL}/api/agents/console` && response.request().method() === 'POST')
    await dialog.getByTestId('agent-launch-submit').click()
    const response = await submission
    expect(response.status()).toBe(502)
    expect(await response.json()).toMatchObject({ status: 'failed', failure: { code: 'auth-missing' } })
    await expect(dialog.getByTestId('agent-request-error')).toContainText('凭据文件中没有所选模型服务商的凭据。')
    await expect(dialog.getByTestId('agent-request-error')).toContainText('服务商：fixture')
    await expect(dialog).toBeVisible()
    await expect(page.locator('body')).not.toContainText(secret)
    expect(server.diagnostics().includes(secret)).toBe(false)
    const screenshot = testInfo.outputPath('launch-auth-failure.png')
    await page.screenshot({ path: screenshot })
    await testInfo.attach('launch-auth-failure', { path: screenshot, contentType: 'image/png' })
    await dialog.getByRole('button', { name: '前往 Login' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible()
    await expect(page.getByText('借用模式', { exact: true })).toBeVisible()
    await expect(page.locator('body')).not.toContainText(secret)
  } finally {
    await server.cleanup()
  }
})
