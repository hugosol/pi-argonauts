import { apiRequest, openApp } from '../../support/auth'
import { expect, test, type Page } from '@playwright/test'
import { appendFileSync } from 'node:fs'
import { postAsAgent, registerAgent, retireAgent, startServer, type E2EServer } from '../../support/support'
import { blockHistoryReads, historyAgent, seedConsoleHistory, seedHistory } from '../../support/history'
import { clickMainTab } from '../../support/ui'

// Approved seams: S1 real delivered browser and S2 independent HTTP client.
// Disk fixtures are time-boundary inputs, not an assertion side channel.
let server: E2EServer | null = null
test.afterEach(async () => { await server?.cleanup(); server = null })

function conversations(count: number) {
  return Array.from({ length: count }, (_, i) => historyAgent({
    sessionId: `native-${String(i + 1).padStart(3, '0')}`,
    sessionName: `Conversation ${i + 1}`,
    harness: 'omp', cwd: 'C:/project/' + 'long-directory-'.repeat(18),
    firstRecordedAt: 946684800000 + (i + 1) * 1000,
  }, { title: `Conversation ${i + 1}` }))
}

async function register(sessionId: string, sessionName: string) {
  return registerAgent(server!, sessionId, { cwd: 'C:/updated', sessionName, harness: 'omp' })
}

function pager(page: Page, position: '顶部' | '底部' = '顶部') {
  return page.getByRole('navigation', { name: '历史分页（' + position + '）', exact: true })
}

async function names(page: Page, expected: string[]) {
  await expect(page.locator('.history-chapter .history-name')).toHaveText(expected)
}
const range = (high: number, low: number) => Array.from({ length: high - low + 1 }, (_, i) => `Conversation ${high - i}`)

// P12/P13: 123 known distinct first times require exact 50/50/23 pages and
// functional first/last/previous/next controls. A client-side truncated list or
// decorative navigation fails exact row contents on a real delivered page.
for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`history navigates exact pages with long content at ${viewport.width}px`, async ({ browser }) => {
    server = await startServer({ history: conversations(123) })
    const context = await browser.newContext({ viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600 })
    try {
      const page = await context.newPage()
      await openApp(page, server.baseURL)
      await clickMainTab(page, 'agent')
      await expect(page.getByRole('tabpanel', { name: '当前会话', exact: true })).toBeVisible()
      await page.getByRole('tab', { name: 'Agent 历史' }).click()
      await names(page, range(123, 74))
      await expect(pager(page).getByRole('button', { name: '首页', exact: true })).toBeDisabled()
      await expect(pager(page).getByRole('button', { name: '上一页', exact: true })).toBeDisabled()
      const bottom = pager(page, '底部')
      const history = page.getByRole('region', { name: 'Agent 历史', exact: true })
      const firstName = history.locator('.history-name').first()
      await expect(bottom).not.toBeInViewport()
      await bottom.scrollIntoViewIfNeeded()
      const tab = page.getByRole('tab', { name: 'Agent 历史' })
      await tab.press('ArrowLeft')
      await expect(page.getByRole('tab', { name: '当前会话', selected: true })).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(tab).toBeFocused()
      await expect(bottom).toBeInViewport()
      await expect(history.getByRole('article').last()).toBeInViewport()
      await expect(bottom.getByRole('button', { name: '上一页' })).toBeDisabled()
      const next = bottom.getByRole('button', { name: '下一页' })
      if (viewport.width < 600) await next.tap()
      else await next.press('Enter')
      await names(page, range(73, 24))
      await expect(history).toBeFocused()
      await expect(firstName).toBeInViewport()
      for (const nav of [pager(page), bottom]) {
        await expect(nav.getByText('第 2 / 3 页 · 共 123 条', { exact: true })).toBeVisible()
      }
      await pager(page).getByRole('button', { name: '上一页', exact: true }).click()
      await names(page, range(123, 74))
      await pager(page).getByRole('button', { name: '末页', exact: true }).click()
      await names(page, range(23, 1))
      await expect(pager(page).getByRole('button', { name: '下一页', exact: true })).toBeDisabled()
      await expect(pager(page).getByRole('button', { name: '末页', exact: true })).toBeDisabled()
      await expect(bottom.getByRole('button', { name: '下一页' })).toBeDisabled()
      await bottom.getByRole('button', { name: '首页', exact: true }).click()
      await names(page, range(123, 74))
      await expect(firstName).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      const buttons = history.getByRole('article').first().getByRole('listitem').first().getByRole('button').filter({ hasText: /^(view|Resume|Rerun|Retro)$/ })
      await expect(buttons).toHaveCount(4)
      const boxes = await buttons.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
      for (const [i, box] of boxes.entries()) {
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.right).toBeLessThanOrEqual(viewport.width)
        if (i) expect(box.left).toBeGreaterThan(boxes[i - 1].right)
      }
      await bottom.scrollIntoViewIfNeeded()
      await page.screenshot({ path: test.info().outputPath(`pagination-${viewport.width}.png`) })
    } finally { await context.close() }
  })
}

test('history tags share the memo draft, filter by explicit choices and stay in their own directory', async ({ page }, info) => {
  server = await startServer({ history: conversations(3) })
  appendFileSync(server.localConfigPath, "\n[core.agent.pi-durable]\nauth_file = 'auth.json'\n")
  await server.restart()
  seedConsoleHistory(server, [{ agentId: 'a'.repeat(32), name: 'Report', purpose: 'chief', dockId: 'main', firstRecordedAt: 1000 }])
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const row = page.getByRole('article', { name: 'Conversation 3' })
  const edit = row.getByRole('button', { name: /备注与标签/ })
  const input = row.getByRole('combobox')
  const save = row.getByRole('button', { name: '保存', exact: true })
  await edit.click()
  await input.fill('放弃')
  await input.press('Enter')
  await row.getByRole('button', { name: '取消', exact: true }).click()
  await edit.click()
  await row.getByRole('textbox').fill('登录')
  await input.fill('Review')
  await input.press('Enter')
  await input.fill('待办')
  await save.click()
  const review = row.getByRole('button', { name: 'Review', exact: true })
  await expect(review).toBeVisible()
  await expect(row.getByRole('button', { name: '待办', exact: true })).toBeVisible()
  const other = page.getByRole('article', { name: 'Conversation 2' })
  await other.getByRole('button', { name: /备注与标签/ }).click()
  await other.getByRole('combobox').fill('rev')
  await page.getByRole('option', { name: 'Review' }).click()
  await other.getByRole('button', { name: '保存', exact: true }).click()
  await expect(other.getByRole('button', { name: 'Review', exact: true })).toBeVisible()
  await row.getByRole('button', { name: '待办', exact: true }).click()
  await names(page, ['Conversation 3'])
  await review.click()
  await names(page, range(3, 2))
  const search = page.getByRole('searchbox', { name: '搜索历史' })
  await search.fill('登录')
  await names(page, ['Conversation 3'])
  await page.screenshot({ path: info.outputPath('tag-search.png') })
  await page.getByRole('button', { name: '清空搜索' }).click()
  await names(page, range(3, 1))
  await search.fill('review')
  await expect(page.getByText('没有匹配的历史。请更换关键词。')).toBeVisible()
  await search.press('ArrowDown')
  await search.press('Enter')
  await names(page, range(3, 2))
  await search.press('Backspace')
  await names(page, range(3, 1))
  await search.press('Escape')
  await edit.click()
  await row.getByRole('button', { name: '移除标签 待办' }).click()
  await save.click()
  await expect(input).toHaveCount(0)
  await search.click()
  await expect(page.getByRole('option', { name: 'Review' })).toBeVisible()
  await expect(page.getByRole('option', { name: '待办' })).toHaveCount(0)
  await search.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await edit.click()
  await input.click()
  await expect(page.getByRole('option', { name: '放弃' })).toHaveCount(0)
  const remove = page.getByRole('button', { name: '删除标签 待办' })
  await expect(remove).toBeVisible()
  await expect(page.getByRole('button', { name: '删除标签 Review' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('tag-editor.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  page.once('dialog', dialog => dialog.accept())
  await remove.click()
  await expect(remove).toHaveCount(0)
  await row.getByRole('button', { name: '取消', exact: true }).click()
  const directory = await apiRequest(page.request, 'GET', server.baseURL + '/api/agents/history')
  expect((await directory.json()).tagLibrary).toEqual([expect.objectContaining({ name: 'Review', count: 2 })])

  await clickMainTab(page, 'console')
  await page.getByRole('tab', { name: '历史', exact: true }).click()
  const log = page.getByRole('region', { name: 'Console 历史' })
  await log.getByRole('button', { name: /备注与标签/ }).click()
  await log.getByRole('combobox').click()
  await expect(page.getByRole('option', { name: 'Review' })).toHaveCount(0)
  await log.getByRole('combobox').fill('review')
  await log.getByRole('button', { name: '保存', exact: true }).click()
  await log.getByRole('button', { name: 'review', exact: true }).click()
  await expect(log.getByText('匹配 1 条 Agent')).toBeVisible()
  await log.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(log.getByText(/没有匹配的历史/)).toBeVisible()
  await log.getByRole('button', { name: 'Chief', exact: true }).click()
  await expect(log.getByText('Report', { exact: true })).toBeVisible()
})

// A match outside the first page must bring its entire Agent into the filtered pages.
test('Agent search waits for composition and pages whole groups across the catalog', { tag: '@time-contract' }, async ({ page }) => {
  const history = conversations(123)
  for (const record of history.slice(1, 51)) record.memo = 'Check %_ reference'
  history[51].memo = 'Check AX reference'
  history.push(historyAgent({
    sessionId: 'matching-fork', harness: 'omp', sessionName: 'Edited branch',
    launchTitle: 'Check %_ reference', firstRecordedAt: history[0].firstRecordedAt + 1,
  }, { agentId: history[0].agentId }))
  server = await startServer({ history })
  const reads: URL[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/agents/history') reads.push(url)
  })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, range(123, 74))
  await pager(page).getByRole('button', { name: '下一页' }).click()
  await names(page, range(73, 24))
  const search = page.getByRole('searchbox', { name: '搜索历史' })
  const before = reads.length
  await search.dispatchEvent('compositionstart')
  await search.fill('check')
  await page.waitForTimeout(500)
  expect(reads).toHaveLength(before)
  await search.fill('  cHeCk %_  ')
  await search.dispatchEvent('compositionend')
  await names(page, range(51, 2))
  await expect(pager(page)).toContainText('第 1 / 2 页 · 共 51 条')
  await pager(page).getByRole('button', { name: '下一页' }).click()
  await names(page, ['Conversation 1'])
  await expect(pager(page)).toContainText('第 2 / 2 页 · 共 51 条')
  const branches = page.getByRole('group', { name: 'Agent 历史目录' }).getByRole('listitem')
  await expect(branches).toHaveCount(2)
  for (const name of ['Conversation 1', 'Edited branch']) await expect(branches.filter({ hasText: name })).toBeVisible()
  expect(reads.slice(before).map(url => [url.searchParams.get('page'), url.searchParams.get('q')])).toEqual([
    ['1', 'cHeCk %_'], ['2', 'cHeCk %_'],
  ])
  await search.fill('native-001')
  await expect(page.getByText('没有匹配的历史。请更换关键词。', { exact: true })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Agent 历史目录' })).toHaveCount(0)
  await page.getByRole('button', { name: '清空搜索' }).click()
  await expect(search).toHaveValue('')
  await names(page, range(123, 74))
  await expect(pager(page)).toContainText('第 1 / 3 页 · 共 123 条')
})

for (const width of [1280, 390]) {
  test(`console pages the full set of matches and returns to the top at ${width}px`, async ({ page }) => {
    server = await startServer()
    appendFileSync(server.localConfigPath, "\n[core.agent.pi-durable]\nauth_file = 'auth.json'\n")
    await server.restart()
    const midnight = await page.evaluate(() => new Date(2000, 0, 1).getTime())
    const longTitle = 'Report 0 Review %_ ' + 'longTitle'.repeat(16)
    const records = Array.from({ length: 101 }, (_, index) => ({
      agentId: index.toString(16).padStart(32, '0'), name: index === 0 ? longTitle : `Report ${index} Review ${index % 2 ? 'AX' : '%_'}`,
      purpose: index === 0 ? 'chief' as const : index === 2 ? 'manager' as const : null,
      dockId: 'dock-only', firstRecordedAt: midnight - index * 1000,
    }))
    seedConsoleHistory(server, records)
    const reads: URL[] = []
    const transcripts: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/api/agents/console/history') reads.push(url)
      if (url.pathname.startsWith('/api/agents/console/history/')) transcripts.push(url.pathname)
    })
    await page.setViewportSize({ width, height: 844 })
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'console')
    await expect(page.getByRole('tabpanel', { name: 'console', exact: true })).toBeVisible()
    await page.getByRole('tab', { name: '历史', exact: true }).click()
    const history = page.getByRole('region', { name: 'Console 历史' })
    const search = history.getByRole('searchbox', { name: '查找历史' })
    const bottom = pager(page, '底部')
    const filters = history.getByRole('group', { name: '会话用途' })
    const all = filters.getByRole('button', { name: '全部' })
    const rows = history.getByRole('list', { name: '历史 Agent' }).getByRole('listitem')
    const titles = rows.locator('.console-history-title')
    await expect(rows).toHaveCount(50)
    await expect(all).toHaveAttribute('aria-pressed', 'true')
    await expect(history.getByRole('heading', { level: 3 })).toHaveText(['2000年1月1日', '1999年12月31日'])
    await expect(rows.first().locator('time')).toHaveText('00:00')
    await expect(rows.nth(1).locator('time')).toHaveText('23:59')
    const title = titles.first()
    const resume = rows.first().getByRole('button', { name: `Resume ${longTitle}`, exact: true })
    await expect(title).toHaveText(longTitle)
    await expect(resume).toBeInViewport()
    const fullyWrapped = () => title.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getClientRects().length > 1 && element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
    })
    if (width === 1280) {
      await expect(title).toHaveCSS('text-overflow', 'ellipsis')
      expect(await title.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      await title.hover()
      await expect.poll(fullyWrapped).toBe(true)
      await search.hover()
      await expect.poll(fullyWrapped).toBe(false)
      const nextRow = rows.nth(1)
      await nextRow.getByRole('button', { name: '新增备注' }).focus()
      await page.keyboard.press('Shift+Tab')
      await expect(nextRow.getByRole('button', { name: /^查看上下文 / })).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(resume).toBeFocused()
    }
    await expect.poll(fullyWrapped).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(bottom).not.toBeInViewport()
    await bottom.getByRole('button', { name: '末页' }).click()
    await expect(history).toBeFocused()
    await expect(pager(page)).toContainText('第 3 / 3 页 · 共 101 条')
    await expect(titles).toHaveText('Report 100 Review %_')
    await expect(search).toBeInViewport()
    await search.fill('  rEvIeW %_  ')
    await expect(rows).toHaveCount(50)
    await expect(titles.last()).toHaveText('Report 98 Review %_')
    await expect(bottom).toContainText('第 1 / 2 页 · 共 51 条')
    await bottom.getByRole('button', { name: '下一页' }).click()
    await expect(rows).toHaveCount(1)
    await expect(titles).toHaveText('Report 100 Review %_')
    await expect(rows).toBeInViewport()
    await expect(search).toHaveValue('  rEvIeW %_  ')
    await expect(pager(page)).toContainText('第 2 / 2 页 · 共 51 条')
    expect(reads.map(url => [url.searchParams.get('page'), url.searchParams.get('q')])).toEqual([
      ['1', null], ['3', null], ['1', 'rEvIeW %_'], ['2', 'rEvIeW %_'],
    ])
    await page.screenshot({ path: test.info().outputPath(`console-pagination-${width}.png`) })
    await pager(page).getByRole('button', { name: '上一页' }).click()
    await expect(titles.first()).toHaveText(longTitle)
    await expect(rows.first()).toBeInViewport()

    for (const [label, purpose, expected] of [
      ['Chief', 'chief', [longTitle]],
      ['Map', 'manager', ['Report 2 Review %_']],
      ['Chat', 'normal', Array.from({ length: 49 }, (_, i) => `Report ${4 + 2 * i} Review %_`)],
    ] as const) {
      const filter = filters.getByRole('button', { name: label, exact: true })
      await filter.click()
      await expect(filter).toHaveAttribute('aria-pressed', 'true')
      await expect(filters.getByRole('button', { pressed: true })).toHaveCount(1)
      await expect(titles).toHaveText([...expected])
      await expect(rows.first().getByText(label, { exact: true })).toBeVisible()
      await expect(search).toHaveValue('  rEvIeW %_  ')
      expect(reads.at(-1)?.searchParams.get('purpose')).toBe(purpose)
    }
    await history.getByRole('button', { name: '清空搜索' }).click()
    await expect(bottom).toContainText('第 1 / 2 页 · 共 99 条')
    await bottom.getByRole('button', { name: '下一页' }).click()
    await expect(pager(page)).toContainText('第 2 / 2 页 · 共 99 条')
    await expect(titles.first()).toHaveText('Report 52 Review %_')
    expect(reads.at(-1)?.searchParams.get('purpose')).toBe('normal')
    await all.click()
    await expect(all).toHaveAttribute('aria-pressed', 'true')
    await expect(bottom).toContainText('第 1 / 3 页 · 共 101 条')
    expect(reads.at(-1)?.searchParams.has('purpose')).toBe(false)
    for (const excluded of [records[100].dockId, records[100].agentId]) {
      await search.fill(excluded)
      await expect(history.getByText('没有匹配的历史。试试其他名称、备注或用途。')).toBeVisible()
      await expect(history.getByRole('navigation')).toHaveCount(0)
      await expect(rows).toHaveCount(0)
      await history.getByRole('button', { name: '清空搜索' }).click()
      await expect(search).toBeFocused()
      await expect(bottom).toContainText('第 1 / 3 页 · 共 101 条')
      await expect(titles.last()).toHaveText('Report 49 Review AX')
    }
    expect(transcripts).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('Agent history refreshes a filtered second page on reconnect and keeps the displaced memo draft', async ({ page }, info) => {
  const host = server = await startServer()
  const original = await register('original', 'Original')
  await retireAgent(host, original)
  await openApp(page, host.baseURL)
  const fork = await registerAgent(host, 'fork', {
    harness: 'omp', cwd: 'C:/updated', sessionName: 'Conversation fork',
    forkSources: [{ kind: 'fork', sessionId: 'fork', parentSessionId: 'original' }],
  })
  expect(fork.agentId).toBe(original.agentId)
  await retireAgent(host, fork)
  const group = async () => {
    const response = await apiRequest(page.request, 'GET', `${host.baseURL}/api/agents/history?agentId=${original.agentId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).sessions[0]
  }
  const before = await group()
  expect(before.records).toMatchObject([{ sessionId: 'fork' }, { sessionId: 'original' }])
  const history = conversations(52)
  history[51].title = history[51].sessionName = 'Unrelated'
  // Place the two-session Agent just beyond a page of later legacy entries.
  history.forEach((record, index) => { record.firstRecordedAt = before.lastConnectedAt + index + 1 })
  await expect.poll(Date.now, { intervals: [10] }).toBeGreaterThan(history[51].firstRecordedAt)
  seedHistory(host, history)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  const search = page.getByRole('searchbox', { name: '搜索历史' })
  await search.fill('  conversation  ')
  await expect(pager(page)).toContainText('第 1 / 2 页 · 共 52 条')
  await pager(page).getByRole('button', { name: '下一页' }).click()
  await names(page, ['Conversation 1', 'Conversation fork'])
  const row = page.getByRole('article', { name: 'Conversation fork', exact: true })
  const records = row.getByRole('listitem')
  await expect(records.locator('strong')).toHaveText(['Conversation fork', 'Original'])
  await row.getByRole('button', { name: '新增备注' }).click()
  const draft = row.getByRole('textbox')
  await draft.fill('Keep this draft')
  const reconnected = await register('original', 'Original')
  expect(reconnected.agentId).toBe(original.agentId)
  await names(page, ['Conversation 2', 'Conversation 1', 'Conversation fork'])
  await expect(pager(page)).toContainText('第 2 / 2 页 · 共 52 条')
  await expect(search).toHaveValue('  conversation  ')
  await expect(row).toContainText('此 Agent 已不在当前页')
  await expect(draft).toHaveValue('Keep this draft')
  await page.screenshot({ path: info.outputPath('reconnected-draft.png'), fullPage: true })
  await row.getByRole('button', { name: '取消', exact: true }).click()
  await names(page, ['Conversation 2', 'Conversation 1'])
  await pager(page).getByRole('button', { name: '首页' }).click()
  await names(page, ['Conversation fork', ...range(51, 3)])
  await expect(records.locator('strong')).toHaveText(['Original', 'Conversation fork'])
  const after = await group()
  expect(after.lastConnectedAt).toBeGreaterThan(before.lastConnectedAt)
  expect(after.records[0]).toMatchObject({ sessionId: 'original', lastConnectedAt: after.lastConnectedAt })
  const connected = new Date(after.lastConnectedAt).toISOString()
  await expect(row.locator('time').first()).toHaveAttribute('datetime', connected)
  await expect(records.first().getByText(/^最近接入：/).locator('time')).toHaveAttribute('datetime', connected)
  await records.first().getByText('会话详情').click()
  const recorded = records.first().getByText(/^首次收录时间：/).locator('time')
  await expect(recorded).toBeVisible()
  await expect(recorded).toHaveAttribute('datetime', new Date(before.records[1].firstRecordedAt).toISOString())
  await page.screenshot({ path: info.outputPath('reconnected-dates.png') })
})

// P16: a registration refreshes the current page once. Status changes and maintenance must not poll history.
test('history follows membership changes without polling and reopens with fresh durable results', { tag: '@time-contract' }, async ({ page }) => {
  server = await startServer({ history: conversations(123) })
  const reads: string[] = []
  page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/agents/history') reads.push(request.url()) })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'agent')
  await expect(page.getByRole('tabpanel', { name: '当前会话', exact: true })).toBeVisible()
  expect(reads).toHaveLength(0)
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, range(123, 74))
  expect(reads).toHaveLength(1)
  const arrival = await register('new-independent-arrival', 'New independent arrival')
  await names(page, ['New independent arrival', ...range(123, 75)])
  expect(reads).toHaveLength(2)
  const status = await postAsAgent(server, '/api/sessions/events', arrival, { kind: 'state', data: { value: 'working' } })
  expect(status.status).toBe(200)
  // Observe beyond the 5s maintenance cadence to catch unintended polling.
  await page.waitForTimeout(6100)
  await names(page, ['New independent arrival', ...range(123, 75)])
  expect(reads).toHaveLength(2)
  await pager(page).getByRole('button', { name: '下一页', exact: true }).click()
  await names(page, range(74, 25))
  expect(reads).toHaveLength(3)
  await pager(page).getByRole('button', { name: '上一页', exact: true }).click()
  await names(page, ['New independent arrival', ...range(123, 75)])
  await pager(page).getByRole('button', { name: '末页', exact: true }).click()
  await names(page, range(24, 1))
  await page.getByRole('tab', { name: '当前会话' }).click()
  await register('new-after-exit', 'Added after exit')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, range(25, 1))
  await page.reload()
  await expect(page.getByRole('tab', { name: 'task', exact: true })).toHaveAttribute('aria-selected', 'true')
  await clickMainTab(page, 'agent')
  await expect(page.getByRole('tabpanel', { name: 'Agent 历史', exact: true })).toBeVisible()
  await names(page, ['Added after exit', 'New independent arrival', ...range(123, 76)])
})

// P13 boundary UI: exact content, no phantom next page for empty/full data,
// and precisely one row on the 51st-record page.
for (const count of [0, 1, 50, 51]) {
  test(`history boundary ${count} has truthful navigation`, async ({ page }) => {
    server = await startServer({ history: conversations(count) })
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'agent')
    await page.getByRole('tab', { name: 'Agent 历史' }).click()
    if (count === 0) {
      await expect(page.getByText('尚无 Agent 历史。已登记的会话会收录在这里。', { exact: true })).toBeVisible()
      await expect(page.locator('.history-chapter')).toHaveCount(0)
    } else await names(page, range(count, count === 51 ? 2 : 1))
    await expect(pager(page).getByRole('button', { name: '首页', exact: true })).toBeDisabled()
    await expect(pager(page).getByRole('button', { name: '上一页', exact: true })).toBeDisabled()
    const next = pager(page).getByRole('button', { name: '下一页', exact: true })
    if (count < 51) {
      await expect(pager(page, '底部')).toHaveCount(0)
      await expect(next).toBeDisabled()
      await expect(pager(page).getByRole('button', { name: '末页', exact: true })).toBeDisabled()
    } else {
      await pager(page, '底部').getByRole('button', { name: '下一页' }).click()
      await names(page, ['Conversation 1'])
      await expect(pager(page, '底部')).toContainText('第 2 / 2 页 · 共 51 条')
      await expect(next).toBeDisabled()
      await pager(page).getByRole('button', { name: '上一页', exact: true }).click()
      await names(page, range(51, 2))
    }
  })
}

test('a history deep link bypasses paging and can reopen the full catalog', async ({ page }) => {
  server = await startServer({ history: conversations(51) })
  await openApp(page, server.baseURL + '/#agent/history/agent-native-001')
  await names(page, ['Conversation 1'])
  await expect(page.getByRole('navigation', { name: '历史分页' })).toHaveCount(0)
  await expect(page.getByRole('searchbox', { name: '搜索历史' })).toHaveCount(0)
  await page.getByRole('tab', { name: '当前会话' }).click()
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, range(51, 2))
  await expect(pager(page, '底部')).toContainText('第 1 / 2 页 · 共 51 条')
})

// An unavailable SQLite table on the next page must not look empty or
// leave stale rows labelled as the new page. Recovery uses the existing toggle.
test('page read failure is explicit and never a fabricated empty page', async ({ page }) => {
  server = await startServer({ history: conversations(51) })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'agent')
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, range(51, 2))
  const restoreReads = blockHistoryReads(server)
  await pager(page, '底部').getByRole('button', { name: '下一页', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('读取 Agent 历史失败')
  await expect(page.getByText('尚无 Agent 历史。已登记的会话会收录在这里。', { exact: true })).toHaveCount(0)
  await expect(page.locator('.history-chapter')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: '历史分页' })).toHaveCount(0)
  restoreReads()
  await page.getByRole('tab', { name: '当前会话' }).click()
  await page.getByRole('tab', { name: 'Agent 历史' }).click()
  await names(page, ['Conversation 1'])
})
