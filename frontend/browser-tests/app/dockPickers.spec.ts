import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Locator } from '@playwright/test'
import { apiRequest, openApp } from '../support/auth'
import { startLoopbackHttpServer, startServer } from '../support/support'
import { activate, clickMainTab, expectNoHorizontalOverflow, jsonPost, saveTask, switchToTaskList } from '../support/ui'

const work = ['z/project', 'a/project']
const files = 'docs/project'
const loose = 'free/project'
const named = { label: '组：未分组', ids: work }
const materials = { label: '组：材料', ids: [files] }
const ungrouped = { label: '未分组', ids: [loose] }
const cases = [
  { name: '未分组在前', sections: [ungrouped, materials, named] },
  { name: '未分组在中', sections: [named, ungrouped, materials] },
  { name: '未分组在末', sections: [materials, named, ungrouped] },
  { name: '仅剩无归属候选', sections: [{ label: '全部 Dock', ids: [...work, files, loose] }] },
]

test.use({ hasTouch: true, viewport: { width: 1280, height: 850 } })

for (const { name, sections } of cases) {
  test(`跨页 Dock 选择：${name}，保存位置与文件绑定互不替代`, async ({ page, request }, info) => {
    const server = await startServer({ nativeWorkflow: true, herdr: {} })
    let providerCalls = 0
    const provider = await startLoopbackHttpServer((_request, response) => {
      providerCalls++
      response.writeHead(503).end()
    })
    try {
      // Saving a disabled rule validates the manager configuration but must not launch it.
      const config = path.dirname(server.configPath)
      fs.writeFileSync(path.join(config, 'auth.json'), JSON.stringify({ fixture: { type: 'api_key', key: 'owned-picker' } }))
      fs.writeFileSync(path.join(config, 'models.json'), JSON.stringify({ providers: { fixture: {
        baseUrl: provider.baseURL + '/v1', api: 'openai-completions', models: [{ id: 'mechanical' }],
      } } }))
      fs.appendFileSync(server.metadataFile, '\n[[models]]\nid = "picker-model"\nlabel = "Local picker"\nprovider_model = "fixture/mechanical"\nthinking = { pi-durable = ["off"] }\n')
      fs.appendFileSync(server.localConfigPath, '\nproject = ' + JSON.stringify(fileURLToPath(new URL('../../../', import.meta.url))) +
        '\n[core.agent.pi-durable]\nauth_file = "auth.json"\n')
      await server.restart()
      const base = server.baseURL
      const post = (endpoint: string, body: object) => jsonPost(base, '/api/' + endpoint, body)
      const group = async (name: string, style: string) => (await post('docks/groups', { name, style })).groups.at(-1).id as string
      const empty = await group('预留', 'corners')
      const flat = sections.length === 1
      const primary = flat ? null : await group('未分组', 'ring')
      const docs = flat ? null : await group('材料', 'checker')
      for (const id of [...work, files, loose]) {
        const directory = path.join(server.cwd, id)
        fs.mkdirSync(directory, { recursive: true })
        if (id === work[0]) execFileSync('git', ['init', '-q', directory])
        if (id === files) fs.writeFileSync(path.join(directory, 'brief.md'), 'review')
        await post('docks', { id, path: directory, groupId: id === files ? docs : id === loose ? null : primary })
      }
      const order = sections.map(section => section === named ? primary : section === materials ? docs : null)
      order.splice(1, 0, empty)
      expect((await apiRequest(request, 'PUT', base + '/api/docks/groups/order', { data: { groupOrder: order } })).ok()).toBe(true)

      // Compare the actual option groups (including member order), not just the flattened list.
      const menu = page.getByRole('listbox')
      async function choose(field: Locator, id: string, touch = false) {
        await activate(field, touch)
        const groups = menu.getByRole('group')
        await expect(groups).toHaveCount(sections.length)
        expect(await groups.evaluateAll(nodes => nodes.map(node => ({
          label: node.getAttribute('aria-label'),
          ids: [...node.querySelectorAll('[role=option]')].map(option => option.getAttribute('data-value')),
        })))).toEqual(sections)
        await expect(menu.locator('.dock-emblem[aria-hidden="true"]')).toHaveCount(flat ? 0 : 2)
        await expect(menu.locator('.dock-type[aria-hidden="true"][data-kind="git"]')).toHaveCount(1)
        await expect(menu.locator('.dock-type[data-kind="folder"]')).toHaveCount(3)
        await expect(menu.getByRole('button')).toHaveCount(0)
        await activate(menu.locator(`[role=option][data-value="${id}"]`), touch)
        await expect(field).toHaveAttribute('value', id)
        await expect(field).toBeFocused()
      }

      await openApp(page, base)
      await clickMainTab(page, 'task')
      await page.getByTestId('task-create-open').click()
      const editor = page.getByTestId('task-dialog')
      await editor.getByTestId('task-name').fill('跨页核对')
      await choose(editor.getByRole('combobox', { name: '默认 Dock' }), work[1])
      await saveTask(page)
      await expect(editor).toBeHidden()
      const task = (await server.getTasks()).tasks[0]
      expect(task).toMatchObject({ defaultDock: work[1] })
      await switchToTaskList(page)
      await page.getByTestId('task-launch-agent').click()
      const agent = page.getByTestId('agent-launch-dialog')
      const target = agent.getByTestId('agent-dock')
      await expect(target).toHaveAttribute('value', work[1])
      await agent.getByTestId('agent-input').fill('保留草稿')
      await choose(target, loose)
      await expect(agent.getByTestId('agent-input')).toHaveValue('保留草稿')
      await agent.getByTestId('agent-launch-close').click()

      const { tasks } = await post('tasks', { name: '材料管理者', taskType: 'manager', harness: 'pi-durable',
        model: 'picker-model', thinking: 'off', skill: null, prompt: 'review' })
      const manager = tasks.find((item: { name: string }) => item.name === '材料管理者').id
      const metadata = path.join(server.cwd, 'meta-data')
      const write = (folder: string, id: string, value: object) => {
        fs.mkdirSync(path.join(metadata, folder), { recursive: true })
        fs.writeFileSync(path.join(metadata, folder, id + '.json'), JSON.stringify(value))
      }
      const behavior = { when: '', description: '', input_rule: '', output_rule: '' }
      write('behaviors', 'check', { ...behavior, id: 'check', name: '检查', task_id: task.id })
      write('behaviors', 'audit', { ...behavior, id: 'audit', name: '归档', script: 'audit.ts' })
      write('behaviors', 'review', { ...behavior, id: 'review', name: '审核', map_file: 'review.json' })
      write('workflow-maps', 'review', { title: '材料审核', description: '', default_manager_task_id: manager,
        nodes: { check: { title: '核对原文', behavior_id: 'check', dock: work[1], blocked_by: [],
          input_message: '核对材料', inputs: { source: 'document' } } },
        default_dock: loose, variables: [{ id: 'document' }], inputs: { brief: { variable: 'document', mode: 'file', required: true } } })

      await clickMainTab(page, 'trigger')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const behaviorField = page.getByLabel('Behavior', { exact: true })
      await button('新增 Trigger').click()
      await button('Task').click()
      await behaviorField.selectOption('check')
      const taskDock = page.getByRole('combobox', { name: 'Dock', exact: true })
      await expect(taskDock).toHaveAttribute('value', work[1])
      await choose(taskDock, work[0])
      page.once('dialog', dialog => dialog.accept())
      await button('Script').click()
      await behaviorField.selectOption('audit')
      await choose(taskDock, loose)
      await button('添加文件').click()
      await choose(page.getByRole('combobox', { name: '文件 Dock', exact: true }), files)
      page.once('dialog', dialog => dialog.accept())
      await button('Map').click()
      await behaviorField.selectOption('review')
      const requirement = page.getByLabel('本次要求')
      await requirement.fill('只核对文件')
      await page.locator('summary').filter({ hasText: '管理者 Task 与 Dock' }).click()
      const managerDock = page.getByRole('combobox', { name: '管理者 Dock' })
      const fileDock = page.getByRole('combobox', { name: '文件 brief 的 Dock' })
      const file = page.getByLabel('文件输入 brief（必需）')
      await choose(managerDock, '')
      await button('保存规则').click()
      await expect(managerDock).toBeFocused()
      await choose(managerDock, work[0])
      await file.fill('brief.md')
      await choose(fileDock, '')
      await page.setViewportSize({ width: 390, height: 844 })
      await button('保存规则').tap()
      await expect(fileDock).toBeFocused()
      await expect(file).toHaveValue('brief.md')
      await expect(requirement).toHaveValue('只核对文件')
      const ruleFile = path.join(path.dirname(server.configPath), 'meta-data', 'triggers.json')
      expect(fs.existsSync(ruleFile)).toBe(false)
      await expectNoHorizontalOverflow(page)
      if (sections[0] === named) await page.screenshot({ path: info.outputPath('trigger-file-required.png') })
      await choose(fileDock, files, true)
      await button('保存规则').tap()
      await expect(page.getByText('规则已保存并生效。')).toBeVisible()
      const [rule] = JSON.parse(fs.readFileSync(ruleFile, 'utf8'))
      expect(rule.enabled).toBe(false)
      expect(rule.action.snapshot).toMatchObject({ manager_task_id: manager, dock_id: work[0], input: '只核对文件',
        file_inputs: [{ id: 'brief', dock_id: files, path: 'brief.md' }] })

      await page.setViewportSize({ width: 1280, height: 850 })
      await clickMainTab(page, 'scheduler')
      await button('材料审核').click()
      await button('编辑 Map 公开规则').click()
      await choose(page.getByRole('combobox', { name: '默认发起 Dock' }), work[0])
      await button('保存公开规则').click()
      await expect(page.getByRole('form', { name: 'Map 公开规则' })).toHaveCount(0)
      await page.setViewportSize({ width: 390, height: 844 })
      await button('发起 Map').tap()
      const launch = page.getByRole('form', { name: '发起 Map' })
      await expect(launch.getByRole('combobox', { name: '管理者 Dock' })).toHaveAttribute('value', work[0])
      await choose(launch.getByRole('combobox', { name: '管理者 Dock' }), work[1], true)
      await button('选择文件 brief').tap()
      await choose(launch.getByRole('combobox', { name: '浏览 Dock' }), files, true)
      await button('brief.md').tap()
      await expect(launch.getByRole('textbox', { name: '文件输入 brief' })).toHaveValue(path.join(server.cwd, files, 'brief.md'))
      await expect(launch.getByRole('combobox', { name: '管理者 Dock' })).toHaveAttribute('value', work[1])
      await launch.getByRole('button', { name: '取消', exact: true }).tap()
      expect(server.herdrCalls()).toEqual([])
      expect(providerCalls).toBe(0)
    } finally { await Promise.all([server.cleanup(), provider.close()]) }
  })
}
