import { apiRequest, openApp } from '../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { startServer, writeBrick, writeSuite, type E2EServer } from '../support/support'
import { clickMainTab, reloadSuiteDefinitions } from '../support/ui'

let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

test('Brick checks report missing declared paths without checking or changing the referencing Suite', async ({ page }) => {
  server = await startServer({ separateCwd: true })
  const directory = writeBrick(server, 'check-paths', {
    name: '检查本地路径', harnesses: ['omp'], skills: ['skills'], extensions: ['missing-extension.ts'],
  })
  const suite = writeSuite(server, {
    id: 'tools', name: '开发工具', harness: 'omp', bricks: ['check-paths'], extensions: ['suite-only.ts'],
  })
  const skills = path.join(path.dirname(server.configPath), 'skills')
  fs.mkdirSync(skills)
  fs.writeFileSync(path.join(directory, 'missing-extension.ts'), 'throw new Error("Package-local decoy")')
  const lsp = '{"servers":{"rust":{"command":"./never-installed-language-server.exe","fileTypes":[".rs"]}}}\n'
  fs.writeFileSync(path.join(directory, 'lsp.json'), lsp)
  const owned = '{"servers":{"owned":{"command":"./suite-only.exe","fileTypes":[".own"]}}}\n'
  fs.writeFileSync(path.join(suite, 'lsp.json'), owned)
  const probe = path.join(path.dirname(server.configPath), 'probe-ran')
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(probe)}, 'confirmed')`]
  fs.writeFileSync(path.join(directory, 'setup.md'), ' \n\t')
  fs.writeFileSync(path.join(directory, 'setup.toml'), `[features.lsp.executable]
type = 'file'
entry = '${process.execPath}'
check_params = ${JSON.stringify(args)}
`)
  await server.restart()
  const endpoint = `${server.baseURL}/api/bricks/check-paths/check`
  const before = fs.readFileSync(path.join(directory, 'brick.json'))
  const readSuite = async () => (await apiRequest(page.request, 'GET', `${server!.baseURL}/api/suites/tools`)).json()
  const saved = await readSuite()
  const probes: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/config/environment/check') probes.push(request.url())
  })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'suite')
  await page.getByRole('button', { name: '开发工具 · tools', exact: true }).click()
  const lspCard = page.getByRole('button', { name: 'LSP', exact: true })
  await expect(lspCard).toContainText('rust')
  await lspCard.click()
  await expect(page.getByRole('button', { name: 'Skills', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const service = page.getByRole('region', { name: 'LSP', exact: true }).getByRole('group').filter({ hasText: 'rust' })
  await expect(service).toContainText('never-installed-language-server.exe')
  await service.locator('summary').click()
  await expect(service.locator('pre')).toBeHidden()
  await page.getByRole('button', { name: '查看原文', exact: true }).click()
  await expect(page.locator('pre').filter({ hasText: owned.trim() })).toBeVisible()
  await expect(page.getByLabel('lsp.json', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /检查配置|检查资源入口/ })).toHaveCount(0)
  await page.getByRole('button', { name: '查看 Brick check-paths 详情' }).click()
  const dialog = page.getByRole('dialog', { name: 'Brick 详情' })
  const detail = dialog.getByRole('region', { name: 'Brick 详情' })
  await expect(detail.getByRole('region', { name: 'setup.toml' })).toContainText('[features.lsp.executable]')
  await expect(detail.getByRole('region', { name: 'setup.md' })).toHaveCount(0)
  await expect(detail.getByRole('heading', { name: /DAP|Prompt Templates|MCP/ })).toHaveCount(0)
  const check = detail.getByRole('button', { name: '检查资源入口' })
  const response = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST')
  await check.click()
  const result = await response
  expect(result.status()).toBe(200)
  expect(result.request().postData()).toBeNull()
  const { warnings } = await result.json()
  expect(warnings).toEqual(expect.arrayContaining([
    expect.stringContaining('missing-extension.ts'), expect.stringContaining('never-installed-language-server.exe'),
  ]))
  const feedback = detail.getByRole('status').filter({ hasText: '本次检查发现以下问题' })
  for (const warning of warnings) await expect(feedback).toContainText(warning)
  await expect(feedback).not.toContainText('SKILL.md')
  await expect(feedback).not.toContainText('suite-only')
  expect(await readSuite()).toEqual(saved)
  expect(fs.readFileSync(path.join(directory, 'brick.json'))).toEqual(before)
  expect(fs.readFileSync(path.join(directory, 'lsp.json'), 'utf8')).toBe(lsp)
  const root = path.dirname(server.configPath)
  fs.writeFileSync(path.join(root, 'missing-extension.ts'), 'throw new Error("Do not execute")')
  fs.writeFileSync(path.join(root, 'never-installed-language-server.exe'), 'not executable')
  await check.click()
  await expect(dialog.getByRole('status')).toContainText('本次检查未发现入口问题')
  await dialog.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('button', { name: '编辑 Suite', exact: true }).click()
  await expect(page.getByLabel('lsp.json', { exact: true })).toHaveValue(owned)
  await expect(page.getByText(/不表示.*安装.*可用/)).toBeVisible()
  await page.getByLabel('lsp.json', { exact: true }).fill('{"servers":{}}')
  await page.getByRole('button', { name: '收起', exact: true }).click()
  await page.getByRole('button', { name: 'Extensions', exact: true }).click()
  await page.getByRole('textbox', { name: 'extension 路径', exact: true }).fill('')
  await page.getByRole('button', { name: '保存 Suite', exact: true }).click()
  await expect(page.getByRole('button', { name: '编辑 Suite', exact: true })).toBeVisible()
  expect(JSON.parse((await readSuite()).files['suite.json'].text)).toMatchObject({ bricks: ['check-paths'], extensions: [] })
  expect(fs.readFileSync(path.join(directory, 'lsp.json'), 'utf8')).toBe(lsp)
  expect(probes).toEqual([])
  expect(fs.readdirSync(skills)).toEqual([])
  expect(fs.existsSync(probe)).toBe(false)
  await clickMainTab(page, 'config')
  await page.getByRole('button', { name: '检查依赖', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '确认第三方探测命令' })
  await expect(confirmation).toContainText('Brick · check-paths')
  expect(fs.existsSync(probe)).toBe(false)
  await confirmation.getByRole('button', { name: '确认并检查' }).click()
  await expect(page.getByRole('group', { name: 'features.lsp', exact: true })).toContainText('通过')
  expect(fs.readFileSync(probe, 'utf8')).toBe('confirmed')
  expect(probes).toEqual([`${server.baseURL}/api/config/environment/check`])
})

test('malformed LSP stays editable, failed saves retain the draft, and repair restores Task choices', async ({ page }) => {
  server = await startServer()
  const directory = writeSuite(server, { id: 'broken-lsp', name: '修复服务', harness: 'omp' })
  const target = path.join(directory, 'lsp.json')
  const malformed = '{"servers":'
  const invalid = '{"servers":{"rust":false}}'
  const repaired = '{\n  "servers": {"rust":{"command":"rust-analyzer","args":[]}},\n  "custom":42\n}\n'
  fs.writeFileSync(target, malformed)
  await reloadSuiteDefinitions(server.baseURL)
  const suite = fs.readFileSync(path.join(directory, 'suite.json'))
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'suite')
  const repair = page.getByRole('button', { name: '修复 broken-lsp', exact: true })
  const errors = page.locator('summary').filter({ hasText: /配置错误.*1/ })
  await expect(errors).toBeVisible()
  await expect(repair).toBeHidden()
  await errors.click()
  await repair.click()
  const editor = page.getByLabel('lsp.json', { exact: true })
  const save = page.getByRole('button', { name: '保存 Suite', exact: true })
  await expect(editor).toHaveValue(malformed)
  await expect(page.getByLabel('suite.json', { exact: true })).toHaveValue(suite.toString('utf8'))
  await expect(page.getByRole('button', { name: '编辑 Suite', exact: true })).toHaveCount(0)
  await editor.fill(invalid)
  await save.click()
  await expect(page.getByRole('alert').filter({ hasText: 'lsp.json' })).toBeVisible()
  await expect(editor).toHaveValue(invalid)
  expect(fs.readFileSync(target, 'utf8')).toBe(malformed)
  await editor.fill(repaired)
  await save.click()
  await expect(page.getByRole('button', { name: '修复服务 · broken-lsp', exact: true })).toBeVisible()
  expect(fs.readFileSync(target, 'utf8')).toBe(repaired)
  expect(fs.readFileSync(path.join(directory, 'suite.json'))).toEqual(suite)
  await clickMainTab(page, 'task')
  await page.getByTestId('task-create-open').click()
  await page.getByTestId('task-name').fill('使用已修复的配置')
  await page.getByTestId('task-next').click()
  await expect(page.getByTestId('task-suite').getByRole('option', { name: '修复服务 · OMP · broken-lsp' })).toBeEnabled()
})
