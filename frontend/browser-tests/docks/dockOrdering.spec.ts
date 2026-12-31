import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { apiRequest, openApp } from '../support/auth'
import { startServer, type E2EServer } from '../support/support'
import { clickMainTab, dockRowFor, expectNoHorizontalOverflow, jsonPost, swipe } from '../support/ui'

let server: E2EServer

test.beforeEach(async () => { server = await startServer() })
test.afterEach(async () => { await server.cleanup() })

async function register(id: string, groupId: string | null, folder = id) {
  const directory = path.join(server.cwd, folder)
  fs.mkdirSync(directory, { recursive: true })
  await jsonPost(server.baseURL, '/api/docks', { id, path: directory, groupId })
}

async function setup(page: Page) {
  const add = (name: string) => jsonPost(server.baseURL, '/api/docks/groups', { name })
  await add('项目')
  await add('材料')
  const { groups: [left, right, empty] } = await add('预留')
  for (const id of ['a', 'b', 'c']) await register(id, left.id)
  for (const id of ['d', 'e']) await register(id, right.id)
  await register('f', null)
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'dock')
  const list = page.getByTestId('dock-list')
  await expect(list).toHaveAttribute('aria-busy', 'false')
  const heading = (name: string) => list.locator('.dock-group__toggle').filter({ hasText: name })
  const handle = (id: string) => list.getByRole('button', { name: '排序 ' + id, exact: true })
  const groupHandle = (name: string) => list.getByRole('button', { name: '排序分组 ' + name, exact: true })
  const members = (name: string) => list.locator(`[data-group-name="${name}"] .dock-item__name`)
  const snapshot = async () => {
    const response = await apiRequest(page.request, 'GET', server.baseURL + '/api/docks')
    expect(response.ok()).toBe(true)
    return response.json()
  }
  return { list, left, right, empty, heading, handle, groupHandle, members, snapshot }
}

test('同组与跨组按行前后插入，跨边界但平铺顺序相同时也要改变归属', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  const { handle, members, list, left, right, snapshot } = await setup(page)
  const writes: unknown[] = []
  page.on('request', req => {
    if (req.method() === 'PUT' && new URL(req.url()).pathname.startsWith('/api/docks/')) writes.push(req.postDataJSON())
  })
  async function insert(id: string, target: string, after: boolean, a: string[], b: string[]) {
    const row = dockRowFor(page, target)
    const height = (await row.boundingBox())!.height
    const count = writes.length
    await handle(id).dragTo(row, { targetPosition: { x: 20, y: after ? height - 5 : 5 } })
    await expect(members('项目')).toHaveText(a)
    await expect(members('材料')).toHaveText(b)
    await expect(handle(id)).toBeFocused()
    await expect(list.locator('[data-drop]')).toHaveCount(0)
    expect(writes).toHaveLength(count + 1)
  }
  await insert('c', 'a', false, ['c', 'a', 'b'], ['d', 'e'])
  await insert('c', 'b', true, ['a', 'b', 'c'], ['d', 'e'])
  await insert('a', 'e', false, ['b', 'c'], ['d', 'a', 'e'])
  await insert('a', 'b', true, ['b', 'a', 'c'], ['d', 'e'])
  const ids = ['b', 'a', 'c', 'd', 'e', 'f']
  await insert('c', 'd', false, ['b', 'a'], ['c', 'd', 'e'])
  expect(writes.at(-1)).toEqual({ ids, move: { id: 'c', groupId: right.id } })
  await insert('c', 'a', true, ['b', 'a', 'c'], ['d', 'e'])
  expect(writes.at(-1)).toEqual({ ids, move: { id: 'c', groupId: left.id } })
  await page.keyboard.press('ArrowDown')
  await expect(handle('c')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(members('项目')).toHaveText(['b', 'c', 'a'])
  await expect(handle('c')).toBeFocused()
  expect(writes).toHaveLength(7)
  expect((await snapshot()).docks.map(({ id }: { id: string }) => id)).toEqual(['b', 'c', 'a', 'd', 'e', 'f'])
})

test('拖到标题追加，折叠、视口与点击边界保持，Tab 离开手柄取消待落点', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 810 })
  const { list, handle, heading, members, snapshot, right } = await setup(page)
  const writes: unknown[] = []
  page.on('request', req => { if (req.method() === 'PUT') writes.push(req.postDataJSON()) })
  const start = async (id: string, target: Locator) => {
    const source = handle(id)
    await expect(source).toBeInViewport({ ratio: 1 })
    await expect(target).toBeInViewport({ ratio: 1 })
    await source.hover()
    await page.mouse.down()
    const box = (await target.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  }
  const drop = list.locator('.dock-group__heading[data-drop="append"]')
  await start('a', heading('材料'))
  await expect(drop).toContainText('材料')
  await page.keyboard.press('Tab')
  await expect(drop).toHaveCount(0)
  await page.mouse.up()
  expect(writes).toEqual([])
  await start('a', heading('材料'))
  await page.mouse.up()
  await expect(members('材料')).toHaveText(['d', 'e', 'a'])
  await expect(heading('项目')).toHaveText('组：项目2')
  await heading('材料').click()
  await page.setViewportSize({ width: 1280, height: 490 })
  await page.mouse.wheel(0, 100)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  const top = await page.evaluate(() => window.scrollY)
  await start('b', heading('材料'))
  await expect(drop).toContainText('材料')
  await expect(heading('材料')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('browser-dock')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('folded-append.png'), animations: 'disabled' })
  expect(await page.evaluate(() => window.scrollY)).toBe(top)
  await page.mouse.up()
  await expect(heading('材料')).toHaveText('组：材料4')
  await expect(heading('材料')).toHaveAttribute('aria-expanded', 'false')
  await expect(heading('材料')).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(top)
  expect((await snapshot()).docks.filter((d: { groupId: string }) => d.groupId === right.id)
    .map((d: { id: string }) => d.id)).toEqual(['d', 'e', 'a', 'b'])
  await handle('c').dragTo(heading('未分组'))
  await expect(members('')).toHaveText(['f', 'c'])
  await expect(heading('项目')).toHaveText('组：项目0')
  await handle('c').dragTo(heading('预留'))
  await expect(members('预留')).toHaveText(['c'])
  await expect(members('')).toHaveText(['f'])
  await expect(list.locator('[data-drop]')).toHaveCount(0)
  expect(writes).toHaveLength(4)
})

test('空组和未分组拖到首中末，隐藏插槽时换序后由手机读回并恢复', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  const { list, left, right, empty, heading, handle, groupHandle, snapshot } = await setup(page)
  const a = left.id, b = right.id, e = empty.id
  async function reorder(name: string, target: string, order: (string | null)[]) {
    const response = page.waitForResponse(r => r.url().endsWith('/api/docks/groups/order'))
    await groupHandle(name).dragTo(heading(target))
    expect((await response).ok()).toBe(true)
    await expect(groupHandle(name)).toBeFocused()
    await expect(list.locator('[data-drop]')).toHaveCount(0)
    expect((await snapshot()).groupOrder).toEqual(order)
  }
  await reorder('预留', '项目', [e, a, b, null])
  await reorder('预留', '未分组', [a, b, null, e])
  await reorder('预留', '材料', [a, e, b, null])
  await reorder('未分组', '项目', [null, a, e, b])
  await reorder('未分组', '材料', [a, e, b, null])
  await reorder('未分组', '材料', [a, e, null, b])
  await handle('f').dragTo(heading('项目'))
  const headers = page.locator('.dock-group__toggle')
  await expect(headers).toHaveText(['组：项目4', '组：预留0', '组：材料2'])
  await reorder('预留', '材料', [a, b, null, e])
  await heading('项目').click()
  const phone = await page.context().browser()!.newPage({ hasTouch: true, viewport: { width: 390, height: 844 } })
  try {
    await openApp(phone, server.baseURL)
    await clickMainTab(phone, 'dock', true)
    const mobile = phone.locator('.dock-group__toggle')
    await expect(mobile).toHaveText(['组：项目4', '组：材料2', '组：预留0'])
    await expect(phone.locator('.dock-item__name')).toHaveText(['a', 'b', 'c', 'f', 'd', 'e'])
    await dockRowFor(phone, 'f').getByRole('button', { name: /^group：/ }).tap()
    await phone.getByLabel('选择分组').selectOption('')
    await expect(mobile).toHaveText(['组：项目3', '组：材料2', '未分组1', '组：预留0'])
    for (const toggle of await mobile.all()) await toggle.tap()
    const grip = phone.getByRole('button', { name: '排序分组 未分组', exact: true })
    const from = (await grip.boundingBox())!
    const to = (await mobile.first().boundingBox())!
    await swipe(grip, { y: to.y - from.y })
    await expect(mobile).toHaveText(['未分组1', '组：项目3', '组：材料2', '组：预留0'])
    await expect(mobile.first()).toHaveAttribute('aria-expanded', 'false')
  } finally { await phone.close() }
  await page.reload()
  await clickMainTab(page, 'dock')
  await expect(headers).toHaveText(['未分组1', '组：项目3', '组：材料2', '组：预留0'])
  await expect(heading('项目')).toHaveAttribute('aria-expanded', 'false')
  await expect(heading('未分组')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.dock-item__name')).toHaveText(['f', 'd', 'e'])
})

test('后续批次失败时分清部分组、未读组和空组，搜索与重新进入不改折叠或顺序', async ({ page }, info) => {
  const add = (name: string) => jsonPost(server.baseURL, '/api/docks/groups', { name })
  await add('本地研究')
  await add('未读材料')
  const { groups: [first, last] } = await add('空位')
  for (let n = 0; n < 10; n++) await register('team/item-' + n, n === 9 ? last.id : first.id, 'folder-' + n)
  const gate = Promise.withResolvers<void>()
  await page.route(url => url.pathname === '/api/docks/overview' && url.searchParams.get('offset') === '8', async route => {
    await gate.promise
    await route.abort('connectionclosed')
  }, { times: 1 })
  await openApp(page, server.baseURL)
  await clickMainTab(page, 'dock')
  const headings = page.locator('.dock-group__toggle')
  const count = page.getByRole('heading', { name: /已登记的目录/ })
  const search = page.getByRole('searchbox')
  const sorting = page.getByRole('button', { name: /^排序/ })
  const firstRow = dockRowFor(page, 'team/item-0')
  try {
    await expect(count).toContainText('已加载 8 / 10')
    await expect(headings).toHaveText(['组：本地研究8 / 9', '组：空位0'])
    await expect(page.locator('.dock-group__empty')).toHaveCount(1)
    await expect(sorting.first()).toBeDisabled()
    await headings.first().click()
    await search.fill('team/item-0')
    await expect(firstRow).toBeVisible()
    await expect(count).toContainText('匹配 1')
    await expect(sorting).toHaveCount(0)
    await search.fill('folder-9')
    await expect(count).toContainText('匹配 0')
    await expect(page.getByText(/没有匹配的目录/)).toHaveCount(0)
  } finally { gate.resolve() }
  await expect(page.getByTestId('dock-overview-error')).toBeVisible()
  await expect(count).toContainText('已显示 8 / 10 · 匹配 0')
  await expect(page.getByText(/没有匹配的目录/)).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 720 })
  await search.fill('folder-0')
  await expect(count).toContainText('已显示 8 / 10 · 匹配 1')
  await expectNoHorizontalOverflow(page)
  await expect(firstRow.getByTestId('open-dock')).toBeEnabled()
  await expect(firstRow.getByTestId('dock-launch-agent')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('partial-search.png'), animations: 'disabled' })
  await search.clear()
  await expect(headings).toHaveText(['组：本地研究8 / 9', '组：空位0'])
  await expect(headings.first()).toHaveAttribute('aria-expanded', 'false')
  await expect(sorting.first()).toBeDisabled()
  await page.reload()
  await clickMainTab(page, 'dock')
  await expect(headings).toHaveText(['组：本地研究9', '组：未读材料1', '组：空位0'])
  await expect(headings.first()).toHaveAttribute('aria-expanded', 'false')
  await expect(sorting.first()).toBeEnabled()
  await search.fill('本地研究')
  await expect(page.getByText(/没有匹配的目录/)).toBeVisible()
  await search.fill('folder-9')
  await expect(headings).toHaveText(['组：未读材料1'])
  await expect(page.locator('.dock-item__name')).toHaveText(['item-9'])
  await expect(sorting).toHaveCount(0)
})
