import { apiRequest, openApp } from '../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { installShippedSuite, startServer } from '../support/support'
import { clickMainTab } from '../support/ui'
import { installCreateBehavior, mapFile, release, stages } from './behaviors/createBehavior'

test.use({ launchOptions: process.env.RUST_SCRIPT_CHROME ? { executablePath: process.env.RUST_SCRIPT_CHROME } : {} })

test('P23 创建 Behavior V2：核对两阶段材料交接、Task 绑定及完整定义，浏览不启动 Run', async ({ page, browser, request }, info) => {
  const server = await startServer({ separateCwd: true, herdr: {} })
  const record: Record<string, unknown> = { browser: browser.version(), passed: false, processesExited: false }
  try {
    fs.copyFileSync(path.join(release, 'tasks.json'), server.storageFile)
    installShippedSuite(server, 'codebase-exploration-omp')
    await server.restart()
    installCreateBehavior(server)

    const response = await apiRequest(request, 'GET', `${server.baseURL}/api/scheduler/maps/${mapFile}`)
    expect(response.status()).toBe(200)
    const map = await response.json()
    record.maps = { [mapFile]: map }
    const shippedMap = JSON.parse(fs.readFileSync(path.join(release, 'workflow-maps', mapFile), 'utf8'))
    expect(map).toEqual(shippedMap)
    expect(map.inputs).toEqual({
      target_type: { variable: 'target_type', mode: 'text', required: true },
      target_ref: { variable: 'target_ref', mode: 'text', required: true },
    })
    expect(map.variables).not.toContainEqual(expect.objectContaining({ id: 'request' }))
    expect(map.outputs).toEqual({ created_behavior: 'created_behavior' })
    expect(Object.keys(map.nodes).sort()).toEqual(stages.map(stage => stage.node))
    const target = { target_type: 'target_type', target_ref: 'target_ref' }
    expect(map.nodes.align_requirements.inputs).toEqual(target)
    expect(map.nodes.design_and_create.inputs).toEqual({ ...target, behavior_requirements: 'behavior_requirements' })
    expect(map.nodes.align_requirements).toMatchObject({
      blocked_by: [], outputs: { behavior_requirements: 'behavior_requirements' },
    })
    expect(map.nodes.design_and_create).toMatchObject({
      blocked_by: ['align_requirements'], outputs: { created_behavior: 'created_behavior' },
    })

    await openApp(page, server.baseURL)
    await clickMainTab(page, 'scheduler')
    await page.getByRole('button', { name: map.title, exact: true }).click()
    const preview = page.getByRole('region', { name: 'Map 预览', exact: true })
    await preview.getByRole('tab', { name: '文件流转' }).click()
    const files = preview.getByRole('region', { name: '文件变量列表' })
    await expect(files.getByRole('button', { name: /created_behavior/ })).toContainText('流程交付')
    const file = preview.getByRole('complementary', { name: '文件详情' })
    for (const id of ['target_type', 'target_ref']) {
      await files.getByRole('button', { name: new RegExp(`^${id}`) }).click()
      await expect(file).toContainText(`流程输入 ${id}（必需 · 文本）`)
      for (const { node } of stages) await expect(file).toContainText(`${map.nodes[node].title}（输入名：${id}）`)
    }
    await preview.getByRole('tab', { name: '节点视图' }).click()
    const nodes = preview.getByRole('region', { name: '节点列表' })
    const details = preview.getByRole('region', { name: 'node 详情' })
    for (const { node, behavior } of stages) {
      const definition = map.nodes[node]
      expect(definition).toMatchObject({ behavior_id: behavior, auto_approved: false, end_node: false })
      await nodes.getByRole('button', { name: `${definition.title} ${node}`, exact: true }).click()
      await expect(details.getByTestId('node-input')).toHaveText(definition.input_message)
      await expect(details.getByRole('region', { name: 'Task.prompt' })).toBeVisible()
    }
    await page.getByRole('button', { name: '发起 Map', exact: true }).click()
    const launch = page.getByRole('form', { name: '发起 Map' })
    await expect(launch.getByRole('textbox', { name: '本次要求', exact: true })).toBeVisible()
    const fields = launch.getByRole('region', { name: '流程参数' })
    await expect(fields.getByRole('textbox')).toHaveCount(2)
    for (const id of ['target_type', 'target_ref']) {
      const field = fields.getByRole('textbox', { name: `文本输入 ${id}`, exact: true })
      await expect(field).toBeVisible()
      await expect(field).toHaveJSProperty('required', false)
    }
    await page.screenshot({ path: info.outputPath(`${mapFile}.png`), fullPage: true })
    await page.setViewportSize({ width: 390, height: 740 })
    const dialog = page.getByRole('dialog', { name: '发起 Map · 创建Behavior-V2', exact: true })
    await expect(dialog.getByRole('button', { name: '确认发起' })).toBeInViewport()
    await expect(fields.getByRole('textbox', { name: '文本输入 target_type' })).toBeVisible()
    await expect(fields.getByRole('textbox', { name: '文本输入 target_ref' })).toBeVisible()
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('text-inputs-narrow.png') })
    await page.setViewportSize({ width: 1280, height: 900 })

    const { tasks } = await server.getTasks()
    const definitions: Record<string, unknown> = {}
    record.expected = definitions
    for (const { file, behavior, task } of stages) {
      const shipped = JSON.parse(fs.readFileSync(path.join(release, 'behaviors', file), 'utf8'))
      expect(shipped).toMatchObject({ id: behavior, task_id: task })
      const target = tasks.find(item => item.id === task)
      expect(target).toMatchObject({ taskType: 'normal' })
      const edit = await apiRequest(request, 'POST', `${server.baseURL}/api/scheduler/behaviors/edit`, { data: { id: behavior } })
      expect(edit.status()).toBe(200)
      const actual = await edit.json()
      definitions[behavior] = actual
      expect(JSON.parse(actual.revision.original)).toEqual(shipped)
      const { id, ...content } = shipped
      expect(actual.content).toEqual(content)

      await openApp(page, server.baseURL)
      await clickMainTab(page, 'behavior')
      await page.getByRole('button', { name: '仅显示 visible Behavior', pressed: true }).click()
      await page.getByRole('button', { name: `${shipped.name} · ${id}`, exact: true }).click()
      const behaviorPreview = page.getByRole('region', { name: 'Behavior 预览', exact: true })
      await expect(behaviorPreview.getByRole('button', { name: `打开 Task：${target!.name}`, exact: true })).toBeEnabled()
      for (const field of ['when', 'description', 'input_rule', 'output_rule']) {
        const region = behaviorPreview.getByRole('region', { name: field, exact: true })
        await expect(region).toHaveText(shipped[field])
        if (shipped[field]) await expect(region).toBeVisible()
        else await expect(behaviorPreview.getByRole('status').filter({ hasText: `当前 ${field}：空文本` })).toBeVisible()
      }
      await page.screenshot({ path: info.outputPath(`${id}.png`), fullPage: true })
      await page.getByRole('button', { name: '编辑 Behavior', exact: true }).click()
      await expect(page.getByRole('combobox', { name: 'Task', exact: true })).toHaveValue(`task:${task}`)
      const { group: _group, ...editable } = content
      expect(JSON.parse(await page.getByLabel('Behavior 内容 JSON', { exact: true }).inputValue())).toEqual(editable)
    }
    record.calls = server.herdrCalls()
    record.tabs = server.herdrTabs()
    expect(record.calls).toEqual([])
    expect(record.tabs).toEqual([])
    record.passed = true
  } finally {
    record.diagnostics = server.diagnostics()
    try { await server.cleanup(); record.processesExited = true }
    finally {
      fs.writeFileSync(info.outputPath('P23-evidence.json'), JSON.stringify(record, null, 2))
      const destination = process.env.RUST_SCRIPT_ACCEPTANCE_DIR
      if (destination) { fs.mkdirSync(destination, { recursive: true }); fs.cpSync(info.outputDir, path.join(destination, 'P23'), { recursive: true }) }
    }
  }
})
