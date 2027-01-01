import { apiRequest, fetchApi, openApp } from '../../support/auth'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

import { registerAgent, startServer, writeSuite, type E2EServer } from '../../support/support'
import { clickMainTab, expectLaunchViewer, reloadSuiteDefinitions, openAgentOptions, dockRowFor } from '../../support/ui'

const TASK = {
  name: '审查',
  harness: 'omp',
  model: 'default',
  thinking: 'default',
  skill: null,
  prompt: '',
}

type LaunchView = {
  launchId: string
  stage: string
  inputSubmitted: boolean
  name: string
}

let server: E2EServer | null = null
let dockRoot: string | null = null

test.afterEach(async () => {
  try { await server?.cleanup() }
  finally {
    server = null
    if (dockRoot !== null) {
      fs.rmSync(dockRoot, { recursive: true, force: true })
      dockRoot = null
    }
  }
})

async function jsonPost(baseURL: string, endpoint: string, body: unknown) {
  const response = await fetchApi(`${baseURL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(`${endpoint} 失败：HTTP ${response.status} ${await response.text()}`)
  }
  return response.json()
}

/** 预建普通目录并登记到真实服务。 */
async function prepareDock(baseURL: string) {
  dockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-argonauts detach docks '))
  const dock = path.join(dockRoot, 'alpha')
  fs.mkdirSync(dock)
  const registered = await jsonPost(baseURL, '/api/docks', { id: 'test/dock', path: dock })
  return registered.docks.find((entry: { id: string }) => entry.id === 'test/dock').id as string
}

async function prepareTask(baseURL: string) {
  const saved = await jsonPost(baseURL, '/api/tasks', TASK)
  return saved.tasks[0] as { id: string }
}

async function openAgentDialog(page: Page, dockPath: string) {
  await clickMainTab(page, 'dock')
  const row = dockRowFor(page, dockPath)
  await expect(row).toHaveCount(1)
  await row.getByTestId('dock-launch-agent').click()
  const dialog = page.getByTestId('agent-launch-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

/** 等待一次发起进入指定阶段；返回完整的公开状态。 */
async function waitForLaunchStage(
  baseURL: string,
  launchId: string,
  stage: string,
  timeout = 20_000,
): Promise<LaunchView> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const response = await fetchApi(`${baseURL}/api/agents/${encodeURIComponent(launchId)}`)
    if (response.ok) {
      const view = (await response.json()) as LaunchView
      if (view.stage === stage) return view
      if (view.stage === 'failed') {
        throw new Error(`发起在到达 ${stage} 之前失败：${JSON.stringify(view)}`)
      }
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 100)
    await promise
  }
  throw new Error(`发起没有在时限内到达 ${stage}：${launchId}`)
}

function callsOfKind(kind: string): Record<string, unknown>[] {
  return (server?.herdrCalls() ?? []).filter((call) => call.kind === kind)
}

function tabs(): Record<string, unknown>[] {
  return server?.herdrTabs() ?? []
}

/** 从页面提交一次发起，并返回后端 202 回执里的公开状态（页面自己的观察结果不算数）。 */
async function submitAndCapture(page: Page, dialog: Locator, input?: string) {
  if (input !== undefined) await dialog.getByTestId('agent-input').fill(input)
  const accepted = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/agents') &&
      response.request().method() === 'POST' &&
      response.status() === 202,
  )
  await dialog.getByTestId('agent-launch-submit').click()
  const response = await accepted
  return (await response.json()) as LaunchView
}

test('AH07 AH13 同一 Task 仅启动保留环境和登记，启动并发送才提交初始 Skill', async ({ page }, testInfo) => {
  server = await startServer({ herdr: {} })
  const dock = await prepareDock(server.baseURL)
  const meta = path.join(path.dirname(server.configPath), 'meta-data')
  fs.mkdirSync(meta, { recursive: true })
  const extension = path.join(meta, 'launch-only.ts')
  fs.writeFileSync(extension, "throw new Error('Fixture must not execute extensions')\n")
  writeSuite(server, { id: 'review', name: '审查', harness: 'omp', extensions: [extension] })
  await reloadSuiteDefinitions(server.baseURL)
  await jsonPost(server.baseURL, '/api/tasks', {
    ...TASK, suite: 'review', model: 'deepseek-flash', thinking: 'high', prompt: '不会发送的固定指示', skill: 'teach',
  })
  await openApp(page, server.baseURL)
  const dialog = await openAgentDialog(page, dock)
  const send = dialog.getByRole('radio', { name: '启动并发送', exact: true })
  const startOnly = dialog.getByRole('radio', { name: '仅启动', exact: true })
  await expect(send).toBeChecked()
  const input = dialog.getByTestId('agent-input')
  const args = '--file "同一 文件"'
  await openAgentOptions(dialog)
  const parameters = dialog.getByRole('textbox', { name: 'Skill 参数' })
  await expect(parameters).toBeHidden()
  await dialog.locator('summary').filter({ hasText: 'Skill 参数' }).click()
  await parameters.fill(args)
  await input.fill('未发送的草稿')
  await startOnly.click()
  await expect(input).toBeHidden()
  await send.click()
  await expect(input).toHaveValue('未发送的草稿')
  await startOnly.click()
  await expect(dialog.getByTestId('agent-suite')).toHaveValue('review')
  await expect(dialog.getByTestId('agent-skill')).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath('start-only.png') })
  const session = { harness: 'omp', sessionId: 'start-only-native' } as const
  server.setHerdrBehavior({ native_session: { agent: 'omp', source: 'herdr:omp', kind: 'id', value: session.sessionId } })
  const start = await submitAndCapture(page, dialog)
  const reader = await expectLaunchViewer(page, session)
  await expect(reader.getByText('暂无对话消息。', { exact: true })).toBeVisible()
  await reader.getByRole('textbox', { name: '回复' }).fill('第一条消息草稿')
  await expect(reader.getByRole('button', { name: '发送', exact: true })).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('start-only-viewer.png') })
  expect(await waitForLaunchStage(server.baseURL, start.launchId, 'succeeded')).toMatchObject({
    session, inputSubmitted: false, progress: { admitted: true, inputReady: true, inputRequired: false },
  })
  expect(callsOfKind('agent_start')).toEqual([expect.objectContaining({
    args: expect.arrayContaining([extension, 'deepseek/deepseek-flash', 'high']),
  })])
  expect(callsOfKind('connect_input')).toHaveLength(0)
  server.setHerdrBehavior({})
  const again = await openAgentDialog(page, dock)
  await openAgentOptions(again)
  await again.locator('summary').filter({ hasText: 'Skill 参数' }).click()
  await again.getByRole('textbox', { name: 'Skill 参数' }).fill(args)
  const accepted = await submitAndCapture(page, again, '第二次原文')
  await waitForLaunchStage(server.baseURL, accepted.launchId, 'succeeded')
  const history = await (await apiRequest(page.request, 'GET', server.baseURL + '/api/agents/history')).json()
  const expected = { suite: 'review', skillArgs: args, trigger: { model: 'deepseek-flash', thinking: 'high', skill: 'teach' } }
  const records = history.sessions.flatMap((group: { records: unknown[] }) => group.records)
  expect(records).toHaveLength(2)
  const first = records.find((row: { launchOptions: { sendInitialMessage: boolean } }) => !row.launchOptions.sendInitialMessage)
  expect(first.launchOptions).toMatchObject({ ...expected, sendInitialMessage: false })
  expect(first.launchOptions).not.toHaveProperty('input')
  const second = records.find((row: { launchOptions: { sendInitialMessage: boolean } }) => row.launchOptions.sendInitialMessage)
  expect(second.launchOptions).toMatchObject({ ...expected, sendInitialMessage: true, input: '第二次原文' })
  expect(callsOfKind('connect_input')).toEqual([expect.objectContaining({ sessionId: second.sessionId,
    input: { name: 'teach', args, instructions: '不会发送的固定指示\n\n第二次原文' } })])
  expect(callsOfKind('agent_prompt')).toHaveLength(0)
  await expectLaunchViewer(page, { harness: 'omp', sessionId: second.sessionId })
  await reader.locator('button[data-session-id="start-only-native"]').click()
  await expect(reader.getByRole('textbox', { name: '回复' })).toHaveValue('第一条消息草稿')
  await reader.getByRole('button', { name: '发送', exact: true }).click()
  await expect(reader.getByText('已提交。消息保存后才会显示在对话中。')).toBeVisible()
  expect(callsOfKind('connect_input').map(call => call.sessionId)).toEqual([second.sessionId, session.sessionId])
  expect(callsOfKind('connect_input')[1].input).toBe('第一条消息草稿')
  await clickMainTab(page, 'agent')
  for (const record of records) {
    const sessionRow = page.locator(`[data-testid="session-card"][data-session-id="${record.sessionId}"]`)
    await sessionRow.getByTestId('session-details-toggle').click()
    await expect(sessionRow.getByText('可投递', { exact: true })).toBeVisible()
  }
})

test('已受理的发起按 Esc 保持打开，点击关闭后加入 viewer，不跳转、不替换选择、不重复投递', async ({ page }, info) => {
  server = await startServer({ herdr: {} })
  const dock = await prepareDock(server.baseURL)
  await prepareTask(server.baseURL)
  const sessionId = 'same-native-id'
  const sessionFile = path.join(server.cwd, 'selected-pi.jsonl')
  fs.writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: server.cwd }) + '\n')
  await registerAgent(server, sessionId, { harness: 'pi', cwd: server.cwd, sessionFile, sessionName: '原来查看的 Pi 会话' })
  const gate = path.join(server.cwd, 'finish-input')
  server.setHerdrBehavior({
    agent_start_delay_ms: 1_500, prompt_gate: { wait_for_file: gate, timeout_ms: 10_000 },
    native_session: { agent: 'omp', source: 'herdr:omp', kind: 'id', value: sessionId },
  })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByTestId('session-card').getByRole('button', { name: 'view' }).click()
  await expectLaunchViewer(page, { harness: 'pi', sessionId })
  const dialog = await openAgentDialog(page, dock)
  const accepted = await submitAndCapture(page, dialog, '关闭弹窗后继续的任务')
  await expect(dialog.getByLabel('发起进度')).toContainText('启动终端正在启动')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('agent-launch-close').click()
  await expect(dialog).toHaveCount(0)
  await expect(dockRowFor(page, dock).getByTestId('dock-launch-agent')).toBeFocused()
  await clickMainTab(page, 'agent')
  const view = page.locator('[data-testid=session-card][data-harness=omp]').getByRole('button', { name: 'view' })
  await expect(view).toHaveAttribute('aria-pressed', 'false')
  fs.writeFileSync(gate, '')
  const finished = await waitForLaunchStage(server.baseURL, accepted.launchId, 'succeeded')
  expect(finished).toMatchObject({ inputSubmitted: true, session: { harness: 'omp', sessionId } })
  await expect(view).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('panel-agent')).toBeVisible()
  await clickMainTab(page, 'viewer')
  const reader = await expectLaunchViewer(page, { harness: 'pi', sessionId })
  const added = reader.getByRole('navigation', { name: '会话列表' }).locator('button[data-harness=omp]')
  await expect(added).toHaveAttribute('data-session-id', sessionId)
  await expect(added).toContainText(accepted.name)
  await page.screenshot({ path: info.outputPath('early-close-viewer.png') })
  await added.click()
  await expectLaunchViewer(page, { harness: 'omp', sessionId })
  expect(tabs()).toHaveLength(1)
  expect(callsOfKind('agent_start')).toHaveLength(1)
  expect(callsOfKind('connect_input').map(call => call.input)).toEqual(['关闭弹窗后继续的任务'])
})

for (const resend of [false, true]) {
  test(`AH07 ${resend ? '重新投递' : '发起'}请求返回前关闭弹窗，成功后只加入空 viewer`, async ({ page }) => {
    const sessionId = 'pending-native'
    const native = { agent: 'omp', source: 'herdr:omp', kind: 'id', value: sessionId }
    server = await startServer({ herdr: { behavior: { native_session: native } } })
    const dock = await prepareDock(server.baseURL)
    await prepareTask(server.baseURL)
    await openApp(page, server.baseURL)
    const dialog = await openAgentDialog(page, dock)
    const input = '关闭弹窗前提交的原文'
    let url = `${server.baseURL}/api/agents`
    if (resend) {
      server.setHerdrBehavior({ native_session: native, reject_input: '首次投递被拒绝' })
      const accepted = await submitAndCapture(page, dialog, input)
      await expect(dialog.getByTestId('agent-launch-failure')).toContainText('首次投递被拒绝')
      server.setHerdrBehavior({ native_session: native })
      url += `/${accepted.launchId}/resend`
    } else {
      await dialog.getByTestId('agent-input').fill(input)
    }

    // Hold only the real response. The backend can complete before the page learns the outcome.
    const release = Promise.withResolvers<void>()
    await page.route(url, async route => {
      const response = await route.fetch()
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    const request = page.waitForRequest(url)
    const view = page.getByTestId('session-card').getByRole('button', { name: 'view', exact: true })
    try {
      if (resend) await dialog.getByRole('button', { name: '重新投递初始指示' }).click()
      else await dialog.getByTestId('agent-launch-submit').click()
      expect((await request).method()).toBe('POST')
      await dialog.getByTestId('agent-launch-close').click()
      await expect(dialog).toHaveCount(0)
      await clickMainTab(page, 'agent')
      await expect(view).toHaveAttribute('aria-pressed', 'false')
    } finally { release.resolve() }
    await expect(view).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('panel-agent')).toBeVisible()
    await clickMainTab(page, 'viewer')
    await expectLaunchViewer(page, { harness: 'omp', sessionId })
    expect(callsOfKind('agent_start')).toHaveLength(1)
    expect(callsOfKind('connect_input').map(call => call.input)).toEqual(resend ? [input, input] : [input])
  })
}

test('浏览器断线后，已接受的发起继续完成且页面不假报成功', async ({ page, context }) => {
  server = await startServer({
    herdr: { behavior: { agent_start_delay_ms: 2_500, prompt_delay_ms: 500 } },
  })
  const dock = await prepareDock(server.baseURL)
  await prepareTask(server.baseURL)
  await openApp(page, server.baseURL)

  const dialog = await openAgentDialog(page, dock)
  const accepted = await submitAndCapture(page, dialog, '断线后继续的任务')
  await expect(dialog.getByLabel('发起进度')).toContainText('启动终端正在启动')
  await expect
    .poll(() => callsOfKind('agent_start').length, { timeout: 10_000 })
    .toBe(1)
  await expect(dialog).toBeVisible()

  // 目标尚未就绪时断开观察：页面失去观察，但发起责任仍在后端。
  await context.setOffline(true)
  await expect(dialog.getByTestId('agent-observation-error')).toBeVisible({ timeout: 10_000 })
  await expect(dialog.getByLabel('发起进度')).not.toContainText(/正在启动|正在提交|等待接入|等待就绪/)
  await expect(dialog).toBeVisible()

  // 独立客户端（不经过这个离线页面）查询到同一次发起完成，且只有一次提交。
  const finished = await waitForLaunchStage(server.baseURL, accepted.launchId, 'succeeded')
  expect(finished.inputSubmitted).toBe(true)
  expect(finished.name).toBe(accepted.name)
  await expect(dialog).toBeVisible()

  const prompts = callsOfKind('connect_input')
  expect(prompts).toHaveLength(1)
  expect(prompts[0].input).toMatch(/^断线后继续的任务(?:\n\n|$)/)
  expect(tabs()).toHaveLength(1)
  expect(tabs()[0].label).toBe(accepted.name)
  expect(
    (server.herdrCalls() ?? []).filter((call) => call.kind === 'unsupported'),
  ).toHaveLength(0)

  await context.setOffline(false)
})

test('AH07 刷新页面只失去观察，不取消发起，也不承诺找回结果', { tag: '@time-contract' }, async ({ page }) => {
  server = await startServer({
    herdr: { behavior: { agent_start_delay_ms: 200, prompt_delay_ms: 2_500 } },
  })
  const dock = await prepareDock(server.baseURL)
  await prepareTask(server.baseURL)
  await openApp(page, server.baseURL)

  const dialog = await openAgentDialog(page, dock)
  const accepted = await submitAndCapture(page, dialog, '刷新后继续的任务')
  await expect(dialog.getByLabel('发起进度')).toContainText(
    '正在提交初始指示',
    { timeout: 10_000 },
  )
  await expect(dialog).toBeVisible()

  // 提交尚未确认时刷新：页面不再持有这次结果，也不显示成功。
  await page.reload()
  await expect(page.getByRole('tabpanel', { name: 'task', exact: true })).toBeVisible()
  await expect(page.getByTestId('agent-launch-dialog')).toHaveCount(0)
  await expect(page.getByRole('tabpanel', { name: 'viewer', exact: true })).toBeHidden()

  // 后端仍完成同一次发起；刷新没有引起重复提交、重建或关闭。
  const finished = await waitForLaunchStage(server.baseURL, accepted.launchId, 'succeeded')
  expect(finished.inputSubmitted).toBe(true)
  const prompts = callsOfKind('connect_input')
  expect(prompts).toHaveLength(1)
  expect(prompts[0].input).toMatch(/^刷新后继续的任务(?:\n\n|$)/)
  expect(tabs()).toHaveLength(1)
  expect(tabs()[0].label).toBe(accepted.name)
  await page.waitForTimeout(300)
  expect(callsOfKind('connect_input')).toHaveLength(1)
  expect(tabs()).toHaveLength(1)
})

test('关闭页面只失去观察，已接受的发起仍在后端完成', async ({ page }) => {
  server = await startServer({
    herdr: { behavior: { agent_start_delay_ms: 2_000, prompt_delay_ms: 400 } },
  })
  const dock = await prepareDock(server.baseURL)
  await prepareTask(server.baseURL)
  await openApp(page, server.baseURL)

  const dialog = await openAgentDialog(page, dock)
  const accepted = await submitAndCapture(page, dialog, '关闭页面后继续的任务')
  await expect(dialog.getByLabel('发起进度')).toContainText('启动终端正在启动')
  await expect
    .poll(() => callsOfKind('agent_start').length, { timeout: 10_000 })
    .toBe(1)
  await expect(dialog).toBeVisible()

  await page.close()

  const finished = await waitForLaunchStage(server.baseURL, accepted.launchId, 'succeeded')
  expect(finished.inputSubmitted).toBe(true)
  const prompts = callsOfKind('connect_input')
  expect(prompts).toHaveLength(1)
  expect(prompts[0].input).toMatch(/^关闭页面后继续的任务(?:\n\n|$)/)
  expect(tabs()).toHaveLength(1)
  expect(tabs()[0].label).toBe(accepted.name)
  expect(
    (server.herdrCalls() ?? []).filter((call) => call.kind === 'unsupported'),
  ).toHaveLength(0)
})
