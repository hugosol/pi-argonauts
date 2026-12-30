import { apiRequest, openApp } from '../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { startServer, writeBrick, writeSuite, type E2EServer } from '../support/support'
import { clickMainTab, dockRowFor, expectLaunchViewer, expectNoHorizontalOverflow, jsonPost, openAgentOptions, reloadSuiteDefinitions } from '../support/ui'

let server: E2EServer | undefined
test.afterEach(async () => { await server?.cleanup(); server = undefined })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const resource = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const fixedList = (page: Page) => page.getByLabel('显示固定 Suite')


async function openSuiteList(page: Page, instance: E2EServer) {
  await reloadSuiteDefinitions(instance.baseURL)
  await openApp(page, instance.baseURL)
  await clickMainTab(page, 'suite')
  await expect(fixedList(page)).not.toBeChecked()
}

async function detail(page: Page, instance: E2EServer, id: string) {
  const response = await apiRequest(page.request, 'GET', `${instance.baseURL}/api/suites/${id}`)
  expect(response.ok(), await response.text()).toBe(true)
  return (await response.json()).files as Record<string, { text: string; hash: string }>
}

test('P3–6 P13: fixed Suites share search and filters; System conditions and Builtin ownership are read-only', async ({ page }, info) => {
  server = await startServer({ separateCwd: true })
  writeSuite(server, { id: 'review', name: 'Review', harness: 'pi' })
  const conflict = writeBrick(server, 'pi-connect-argo', { extensions: ['./counterfeit.ts'] })
  fs.writeFileSync(path.join(conflict, 'setup.md'), 'Wrong guide')
  await openSuiteList(page, server)
  await expect(button(page, 'Review · review')).toBeVisible()
  const system = button(page, 'Pi System · pi-system')
  await expect(system).toHaveCount(0)
  await fixedList(page).check()
  for (const name of ['Pi System · pi-system', 'Pi Common · pi-common', 'OMP System · omp-system', 'OMP Common · omp-common']) {
    await expect(button(page, name)).toBeVisible()
  }
  await button(page, 'Pi').click()
  await expect(button(page, 'OMP System · omp-system')).toHaveCount(0)
  await page.getByLabel('搜索 Suite').fill('system')
  await expect(button(page, 'Pi Common · pi-common')).toHaveCount(0)
  await expect(button(page, 'Review · review')).toHaveCount(0)
  await system.click()
  const form = page.getByRole('form', { name: 'Suite 概览' })
  await expect(form).toContainText(/System Suite.*产品内置.*只读/)
  await expect(form.getByRole('button', { name: /删除 Suite|编辑 Suite|配置说明/ })).toHaveCount(0)
  await expect(form.getByRole('switch')).toHaveCount(0)
  await button(page, 'Extensions').click()
  await expect(resource(page, 'Extensions').getByRole('listitem')).toHaveText([
    /pi-system.*pi-connect-argo.*受管接入.*pi-connect-argo\.mjs/,
    /pi-system.*pi-herdr-agent-state.*仅 Herdr TUI.*pi-herdr-agent-state\.ts/,
    /pi-system.*pi-node-agent.*节点分步交接.*pi-node-agent\.mjs/,
    /pi-system.*pi-chief-report.*chief 直接委派单次交付.*pi-chief-report\.mjs/,
    /pi-system.*pi-suite.*Pi 受管会话.*pi-suite\.mjs/,
  ])
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page)
  await expect(button(page, '切换 Suite')).toHaveAccessibleDescription('Pi System')
  await expect(page.getByRole('button', { name: /删除 Suite|编辑 Suite/ })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('pi-system-mobile.png'), fullPage: true })
  await clickMainTab(page, 'brick')
  await page.getByLabel('搜索 Brick').fill('pi-connect-argo')
  await expect(resource(page, '定义错误')).toContainText(/pi-connect-argo.*重号/)
  await expect(resource(page, 'Feature')).toHaveCount(0)
  await resource(page, 'Builtin').getByRole('button', { name: / · pi-connect-argo$/ }).click()
  const item = resource(page, 'Brick 详情')
  await expect(button(page, '切换 Brick')).toHaveAccessibleDescription('pi-connect-argo')
  for (const text of ['Builtin Brick', '产品内置', '受管接入', 'pi-system', 'pi-connect-argo.mjs']) await expect(item).toContainText(text)
  await expect(item).not.toContainText('counterfeit.ts')
  await item.getByRole('button', { name: '检查资源入口' }).click()
  await expect(item.getByRole('status')).toContainText('本次检查未发现入口问题')
  expect(fs.existsSync(path.join(path.dirname(server.configPath), 'extension-executed'))).toBe(false)
  await expect(item.getByRole('textbox')).toHaveCount(0)
  await expect(item.getByRole('button', { name: '配置说明' })).toHaveCount(0)
  await expect(item.getByRole('region', { name: /^setup\.(md|toml)$/ })).toHaveCount(0)
  await expect(item).not.toContainText(/Wrong guide|未提供 setup|未填写|未声明/)
  await expectNoHorizontalOverflow(page)
  expect(fs.readFileSync(path.join(conflict, 'brick.json'), 'utf8')).toContain('counterfeit.ts')
})

for (const harness of ['pi', 'omp'] as const) {
  test(`P7 P8 P39: ${harness} Common saves and clears ordered references and host-specific resources`, async ({ page }) => {
    server = await startServer()
    writeBrick(server, 'shared', { skills: ['./team'] })
    writeBrick(server, 'other-host', { harnesses: [harness === 'pi' ? 'omp' : 'pi'] })
    const id = `${harness}-common`
    const name = harness === 'pi' ? 'Pi Common' : 'OMP Common'
    const other = harness === 'pi' ? 'omp-common' : 'pi-common'
    await openSuiteList(page, server)
    const sibling = await detail(page, server, other)
    await fixedList(page).check()
    const open = button(page, `${name} · ${id}`)
    await open.click()
    const edit = button(page, '编辑 Suite')
    await expect(page.getByRole('form')).toContainText(/Common Suite.*用户维护.*SQLite/)
    await expect(page.getByRole('button', { name: /配置说明|删除 Suite/ })).toHaveCount(0)
    await edit.click()
    await expect(page.getByLabel('Suite 名称')).toHaveCount(0)
    await expect(page.getByLabel('适用宿主')).toHaveCount(0)
    await expect(page.getByRole('switch')).toHaveCount(0)
    await button(page, `移除 Brick ${harness}-model-cost`).click()
    await button(page, '添加 Brick shared').click()
    await expect(button(page, '添加 Brick other-host')).toHaveCount(0)
    await button(page, `添加 Brick ${harness}-model-cost`).click()
    await button(page, `上移 Brick ${harness}-model-cost`).click()
    const refs = resource(page, 'Brick 引用')
    await expect(refs.getByRole('listitem')).toHaveText([/model-cost/, /shared/])
    const inputs = [
      ['Skills', 'skill 路径', './personal'], ['Extensions', 'extension 路径', './mine.ts'],
      ['MCP', 'mcp.json', '{"mcpServers":{"search":{"command":"local"}}}'],
      ...(harness === 'pi' ? [['Prompt Templates', 'Prompt templates', './review.md']] : [
        ['LSP', 'lsp.json', '{"servers":{"rust":{"command":"rust-analyzer"}}}'],
        ['DAP', 'dap.json', '{"adapters":{"debug":{"command":"codelldb"}}}'],
      ]),
    ]
    for (const title of harness === 'pi' ? ['LSP', 'DAP'] : ['Prompt Templates']) await expect(button(page, title)).toHaveCount(0)
    for (const [title, label, text] of inputs) {
      await button(page, title).click()
      await page.getByRole('textbox', { name: label, exact: true }).fill(text)
      await button(page, '收起').click()
    }
    await button(page, '保存 Suite').click()
    await expect(edit).toBeVisible()
    const files = await detail(page, server, id)
    expect(JSON.parse(files['suite.json'].text)).toEqual({ name, harness, skills: ['./personal'], extensions: ['./mine.ts'],
      bricks: [`${harness}-model-cost`, 'shared'], ...(harness === 'pi' && { prompts: ['./review.md'] }) })
    for (const [, label, text] of inputs) if (label.endsWith('.json')) expect(files[label].text).toBe(text)
    await button(page, '返回 Suite 列表').click()
    await open.click()
    await edit.click()
    await button(page, '移除 Brick shared').click()
    await button(page, `移除 Brick ${harness}-model-cost`).click()
    for (const [title, label, text] of inputs) {
      await button(page, title).click()
      const input = page.getByRole('textbox', { name: label, exact: true })
      await expect(input).toHaveValue(text)
      await input.fill('')
      await button(page, '收起').click()
    }
    await button(page, '保存 Suite').click()
    await expect(edit).toBeVisible()
    await server.restart()
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'suite')
    await fixedList(page).check()
    await open.click()
    await expect(refs).toContainText('未引用 Brick')
    const empty = await detail(page, server, id)
    expect(Object.keys(empty)).toEqual(['suite.json'])
    expect(JSON.parse(empty['suite.json'].text)).toEqual({ name, harness, skills: [], extensions: [], ...(harness === 'pi' && { prompts: [] }) })
    expect(await detail(page, server, other)).toEqual(sibling)
  })
}

test('P11–13 P24 P28–29 P32 P34: partial Common diagnostics and effective origins never replace Feature input', async ({ page }) => {
  server = await startServer()
  const root = path.dirname(server.configPath)
  const tools = writeBrick(server, 'shared', { extensions: ['./shared.ts'] })
  const damaged = writeBrick(server, 'damaged', {})
  fs.writeFileSync(path.join(damaged, 'brick.json'), '{')
  const nonCore = writeBrick(server, 'extra', {})
  fs.writeFileSync(path.join(nonCore, 'mcp.json'), JSON.stringify({ mcpServers: { optional: { command: '${environment.features.extra}' } } }))
  const directory = writeSuite(server, { id: 'review', harness: 'omp', name: 'Review', skills: ['./same'], bricks: ['shared', 'extra'] })
  fs.writeFileSync(path.join(nonCore, 'setup.toml'), `[features.extra.executable]\ntype = 'file'\nentry = '${process.execPath}'\n`)
  fs.writeFileSync(path.join(directory, 'mcp.json'), '{"mcpServers":{"search":{"command":"./not-installed.exe"}}}')
  await server.restart()
  const common = { name: 'OMP Common', harness: 'omp', bricks: ['omp-model-cost', 'shared', 'extra', 'missing', 'damaged', 'pi-model-cost'], skills: ['./same'] }
  const setup = await apiRequest(page.request, 'PUT', `${server.baseURL}/api/suites/omp-common`, { data: { id: 'omp-common', files: {
    'suite.json': { text: JSON.stringify(common), hash: null },
    'mcp.json': { text: '{"mcpServers":{"search":{"command":"local","args":["--old"]},"mine":{"command":"shared-tool"}}}', hash: null },
  } } })
  expect(setup.ok(), await setup.text()).toBe(true)
  await openSuiteList(page, server)
  await fixedList(page).check()
  await button(page, 'OMP Common · omp-common').click()
  expect(fs.readFileSync(path.join(damaged, 'brick.json'), 'utf8')).toBe('{')
  const issue = page.getByRole('form').getByRole('alert')
  for (const text of ['missing', 'damaged', 'pi-model-cost']) await expect(issue).toContainText(text)
  await expect(issue).not.toContainText('extra')
  await button(page, 'MCP').click()
  await expect(resource(page, 'MCP')).toContainText(/optional.*omp-common.*extra.*environment.features.extra/s)
  await button(page, '收起').click()
  await button(page, 'Extensions').click()
  const extensions = resource(page, 'Extensions')
  await expect(extensions).toContainText('omp-model-cost.mjs')
  await expect(extensions).toContainText('shared.ts')
  await button(page, 'Review · review').click()
  const toggle = page.getByLabel('显示固定资源')
  await expect(toggle).not.toBeChecked()
  await expect(extensions).not.toContainText('omp-system')
  await toggle.check()
  await expect(extensions).toContainText('omp-system')
  await expect(extensions).toContainText('omp-common')
  const modelCost = button(page, '查看 Brick omp-model-cost 详情')
  await modelCost.hover()
  await expect(extensions.getByRole('listitem').filter({ hasText: 'omp-model-cost.mjs' })).toHaveAttribute('data-link', 'linked')
  await extensions.getByText('omp-connect-argo', { exact: true }).hover()
  await expect(button(page, '查看 Brick omp-connect-argo 详情')).toHaveAttribute('data-link', 'linked')
  await expect(modelCost).not.toHaveAttribute('data-link', 'linked')
  await expect(modelCost).toHaveCSS('opacity', '1')
  await expect(extensions.getByRole('listitem').filter({ hasText: 'shared.ts' })).toHaveText([/review.*shared/])
  await button(page, '收起').click()
  await button(page, 'Skills').click()
  await expect(resource(page, 'Skills').getByRole('listitem')).toHaveText([/omp-common.*Suite 自有.*same/])
  await button(page, '收起').click()
  await button(page, 'MCP').click()
  const mcp = resource(page, 'MCP')
  await expect(mcp).toContainText(/search.*review.*Suite 自有.*not-installed/s)
  await expect(mcp).not.toContainText('--old')
  await expect(mcp).toContainText(/mine.*omp-common.*Suite 自有.*shared-tool/s)
  await expect(mcp).toContainText(/optional.*review.*extra.*environment.features.extra/s)
  await expect(button(page, '检查配置')).toHaveCount(0)
  await expect(button(page, '配置说明')).toHaveCount(0)
  const fixed = resource(page, '固定 Brick 引用')
  const duplicate = fixed.getByRole('button', { name: '查看 Brick extra 详情' })
  const winner = page.getByRole('button', { name: '查看 Brick extra 详情' }).first()
  await expect(duplicate).toHaveAttribute('data-link', 'idle')
  await mcp.locator('summary').filter({ hasText: 'optional' }).hover()
  await expect(winner).toHaveAttribute('data-link', 'linked')
  await expect(duplicate).toHaveAttribute('data-link', 'idle')
  await winner.click()
  const popup = page.getByRole('dialog', { name: 'Brick 详情' })
  await expect(popup).toContainText('features.extra')
  await expect(popup.getByRole('region', { name: 'setup.toml' })).toContainText('[features.extra.executable]')
  await expect(popup.getByRole('region', { name: 'setup.md' })).toHaveCount(0)
  await popup.getByRole('button', { name: '检查资源入口' }).click()
  await expect(popup.getByRole('status')).toContainText('本次检查未发现入口问题')
  await expect(popup).not.toContainText('not-installed.exe')
  await popup.getByRole('button', { name: '关闭' }).click()
  await button(page, '编辑 Suite').click()
  await expect(fixed.getByRole('button', { name: /移除|上移|下移|添加/ })).toHaveCount(0)
  await expect(mcp.getByRole('textbox')).toHaveValue('{"mcpServers":{"search":{"command":"./not-installed.exe"}}}')
  await expect(mcp).toContainText('shared-tool')
  await page.getByLabel('Suite 名称').fill('Updated')
  await button(page, '保存 Suite').click()
  await expect(button(page, '编辑 Suite')).toBeVisible()
  expect(JSON.parse(fs.readFileSync(path.join(directory, 'suite.json'), 'utf8'))).toEqual({
    name: 'Updated', harness: 'omp', bricks: ['shared', 'extra'], skills: ['./same'], extensions: [],
  })
  expect(fs.existsSync(path.join(root, 'meta-data', 'suites', 'omp-common'))).toBe(false)
  fs.writeFileSync(path.join(tools, 'brick.json'), '{"name":"shared","harnesses":["omp"],"extensions":["./reloaded.ts"]}')
  await page.reload()
  await clickMainTab(page, 'suite')
  await button(page, 'Updated · review · Extensions').click()
  await expect(extensions).toContainText('shared.ts')
  await button(page, '重新加载定义').click()
  await expect(extensions).toContainText('reloaded.ts')
  await expect(extensions).not.toContainText('shared.ts')
  await clickMainTab(page, 'brick')
  await page.getByLabel('搜索 Brick').fill('shared.ts')
  await expect(page.getByText('没有匹配的 Brick。')).toBeVisible()
  await page.getByLabel('搜索 Brick').fill('reloaded.ts')
  const card = button(page, 'shared · shared')
  await expect(card).toContainText(/引用\s*2/)
  await card.click()
  const item = resource(page, 'Brick 详情')
  for (const text of ['Feature Brick', 'omp-common', 'review']) await expect(item).toContainText(text)
})

test('P31 P35 P36: replace or clear a broken Feature for one launch without modifying Task or Common', async ({ page }) => {
  server = await startServer({ herdr: {} })
  const root = path.dirname(server.configPath)
  const dock = 'test/dock'
  await jsonPost(server.baseURL, '/api/docks', { id: dock, path: root })
  const dir = writeSuite(server, { id: 'broken', name: 'Broken', harness: 'omp' })
  const marker = path.join(root, 'replacement.ts')
  fs.writeFileSync(marker, 'throw new Error("not executed by controlled host")')
  writeSuite(server, { id: 'working', name: 'Working', harness: 'omp', extensions: [marker] })
  await reloadSuiteDefinitions(server.baseURL)
  const { tasks } = await jsonPost(server.baseURL, '/api/tasks', { name: 'Review', harness: 'omp', suite: 'broken', model: 'default', thinking: 'default', prompt: '' })
  const common = await detail(page, server, 'omp-common')
  fs.writeFileSync(path.join(dir, 'suite.json'), '{"name":"Broken","harness":"omp","bricks":["missing"]}')
  await reloadSuiteDefinitions(server.baseURL)
  await openApp(page, server.baseURL)
  const launches = []
  for (const choice of ['working', 'working', '']) {
    if (launches.length === 1) {
      await clickMainTab(page, 'suite')
      await fixedList(page).check()
      await button(page, 'Working · working').click()
      await page.getByLabel('显示固定资源').check()
      await button(page, '编辑 Suite').click()
      await page.getByLabel('Suite 名称').fill('Revised')
      await button(page, '保存 Suite').click()
      await expect(button(page, '编辑 Suite')).toBeVisible()
      const files = await detail(page, server, 'working')
      expect(JSON.parse(files['suite.json'].text)).toEqual({ name: 'Revised', harness: 'omp', extensions: [marker], skills: [] })
    }
    await clickMainTab(page, 'dock')
    await dockRowFor(page, dock).getByTestId('dock-launch-agent').click()
    const dialog = page.getByTestId('agent-launch-dialog')
    await openAgentOptions(dialog)
    const picker = dialog.getByTestId('agent-suite')
    await expect(picker).toHaveValue('broken')
    const submit = dialog.getByTestId('agent-launch-submit')
    await expect(submit).toBeDisabled()
    expect(await picker.locator('option:not([disabled])').evaluateAll(opts => opts.map(o => (o as HTMLOptionElement).value))).toEqual(['', 'working'])
    await picker.selectOption(choice)
    await dialog.getByTestId('agent-input').fill('One launch')
    await submit.click()
    await expectLaunchViewer(page, { harness: 'omp', receiver: server })
    const start = server.herdrCalls().filter(call => call.kind === 'agent_start').at(-1)!
    launches.push(start.args)
    expect((start.args as string[]).includes(marker)).toBe(Boolean(choice))
    expect(start.args).toContain(path.join(root, 'lib', 'extensions', 'omp-model-cost.mjs'))
    expect((await server.getTasks()).tasks).toEqual(tasks)
    expect(await detail(page, server, 'omp-common')).toEqual(common)
  }
  expect(server.herdrTabs()).toHaveLength(3)
  expect(launches[1]).toEqual(launches[0])
})
