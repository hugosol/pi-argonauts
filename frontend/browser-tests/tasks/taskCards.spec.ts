import { openApp } from '../support/auth'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { startServer } from '../support/support'
import { activate, clickMainTab, expectNoHorizontalOverflow, saveTask, switchToTaskList } from '../support/ui'

async function openStyles(page: Page, touch = false) {
  await activate(page.getByRole('button', { name: '选择卡面样式', exact: true }), touch)
  const picker = page.getByRole('dialog', { name: '选择卡面样式', exact: true })
  await expect(picker).toBeVisible()
  return picker
}

// Observe the background itself, not flip transitions or a particular number of CSS layers.
function playing(face: Locator) {
  return face.evaluate(element => element.querySelector('.task-card__art')?.shadowRoot
    ?.getAnimations().some(animation => animation.playState === 'running') ?? false)
}

test('卡面预览与保存结果一致，滚出视口停止播放，两种视图的分组悬停色相同', async ({ page }, info) => {
  const server = await startServer({ taskBackgrounds: true })
  try {
    await openApp(page, server.baseURL)
    await clickMainTab(page, 'task')
    await page.getByTestId('task-create-open').click()
    const editor = page.getByTestId('task-dialog')
    await editor.getByTestId('task-name').fill('夜间审查')
    const picker = await openStyles(page)
    const option = (name: string) => picker.getByRole('button', { name, exact: true })
    const preview = picker.locator('.task-card--preview')
    const front = preview.locator('.task-card__front')
    const back = preview.locator('.task-card__back')
    await expect(option('正面')).toHaveAttribute('aria-pressed', 'true')
    await expect(option('默认')).toHaveAttribute('aria-pressed', 'true')
    const landscapes = new Set<string>()
    for (const name of ['要塞', '森林', '港湾', '山谷', '平原', '都城', '雪境', '荒漠']) {
      await option(name).click()
      await expect(option(name)).toHaveAttribute('aria-pressed', 'true')
      const landscape = front.locator('svg[data-landscape]')
      await expect(landscape).toBeVisible()
      const id = await landscape.getAttribute('data-landscape')
      expect(id).toBeTruthy()
      landscapes.add(id!)
    }
    expect(landscapes.size).toBe(8)
    await option('浮光').click()
    await expect(front).toHaveAttribute('data-style', 'lights')
    await expect.poll(() => playing(front)).toBe(true)
    await option('背面').click()
    await expect(option('默认')).toHaveAttribute('aria-pressed', 'true')
    await expect(back).toHaveAttribute('data-style', 'default')
    await expect(back.getByText('夜间审查', { exact: true })).toBeVisible()
    await option('浮光').click()
    await expect(back).toHaveAttribute('data-style', 'lights')
    await expect(back.getByText(/思考：/)).toBeVisible()
    await option('正面').click()
    await expect(option('浮光')).toHaveAttribute('aria-pressed', 'true')
    await option('星空').click()
    await expect(front).toHaveAttribute('data-style', 'starfield')
    await expect.poll(() => playing(front)).toBe(true)
    await expect(front.getByText('夜间审查', { exact: true })).toBeVisible()
    await expect(preview.locator('button')).toHaveCount(0)
    await picker.screenshot({ path: info.outputPath('preview.png') })
    await option('完成').click()
    await expect(picker).toBeHidden()
    const trigger = editor.getByRole('button', { name: '选择卡面样式', exact: true })
    await expect(trigger).toContainText('星空')
    await expect(trigger).toContainText('浮光')
    expect((await server.getTasks()).tasks).toEqual([])
    await saveTask(page)
    await expect(editor).toBeHidden()
    const { tasks: stored } = await server.getTasks()
    expect(stored).toEqual([{
      id: expect.any(String), name: '夜间审查', taskType: 'normal', harness: 'omp',
      model: 'default', thinking: 'default', skill: null, prompt: '',
      cardStyle: { front: 'starfield', back: 'lights' },
    }])
    const [saved] = stored
    const list = page.getByTestId('task-list')
    const card = list.locator(`[data-task-id="${saved.id}"]`)
    await expect(card.locator('.task-card__front')).toHaveAttribute('data-style', 'starfield')
    await expect(card.locator('.task-card__back')).toHaveAttribute('data-style', 'lights')
    const group = list.locator('summary').first()
    const button = card.getByRole('button', { name: /group：夜间审查/ })
    async function hoverColors(target: typeof group) {
      await target.hover()
      return target.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished))
        const style = getComputedStyle(element)
        return [style.color, style.backgroundColor, getComputedStyle(element, '::before').backgroundColor]
      })
    }
    const cardColors = await hoverColors(group)
    await card.hover()
    const actionColors = await hoverColors(button)
    await switchToTaskList(page)
    expect(await hoverColors(group)).toEqual(cardColors)
    expect(await hoverColors(button)).toEqual(actionColors)

    // Changing the real catalog must not replace a saved ID or write a fallback into the draft.
    await card.getByTestId('task-edit').click()
    await openStyles(page)
    const starfield = path.join(path.dirname(server.metadataFile), 'task-backgrounds', 'starfield')
    const parked = path.join(path.dirname(server.metadataFile), 'parked-starfield')
    fs.renameSync(starfield, parked)
    await option('刷新背景库').click()
    await expect(option('星空')).toHaveCount(0)
    await expect(front).toHaveAttribute('data-style', 'default')
    fs.renameSync(parked, starfield)
    await option('刷新背景库').click()
    await expect(option('星空')).toHaveAttribute('aria-pressed', 'true')
    await expect(front).toHaveAttribute('data-style', 'starfield')
    await option('完成').click()
    await editor.getByTestId('task-cancel').click()
    await expect(editor).toBeHidden()
    expect((await server.getTasks()).tasks).toEqual(stored)

    const tasks = Array.from({ length: 48 }, (_, i) => ({ ...saved, id: `task-${i}`, name: `Task ${i}` }))
    fs.writeFileSync(server.storageFile, JSON.stringify({ tasks }))
    await page.setViewportSize({ width: 1280, height: 540 })
    await page.reload()
    await clickMainTab(page, 'task')
    const first = list.getByTestId('task-item').first()
    const last = list.getByTestId('task-item').last()
    const firstPlaying = () => playing(first.locator('.task-card__front'))
    await first.scrollIntoViewIfNeeded()
    await expect.poll(firstPlaying).toBe(true)
    await last.scrollIntoViewIfNeeded()
    await expect(first).not.toBeInViewport()
    await expect.poll(firstPlaying).toBe(false)
    await first.scrollIntoViewIfNeeded()
    await expect.poll(firstPlaying).toBe(true)
  } finally {
    await server.cleanup()
  }
})

test.describe('手机 Task 名册', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('同组首屏容纳 18 张卡，窄屏可读，筛选和章节状态随视图保留', async ({ page }, info) => {
    const server = await startServer({ safeShutdown: true })
    try {
      const scenes = ['fortress', 'forest', 'harbor', 'valley', 'plains', 'city', 'snow', 'desert']
      const names = ['检查前端、后端和部署环境的全部依赖并生成报告', '前端开发', '回归测试', '需求分析', '代码审查', '编辑文档',
        '依赖巡检', '构建发布', '排查问题', '接口设计', '修复缺陷', '日志分析', '开发工具', '方案评审', '维护脚本', '数据迁移', '检查样式', '验证环境']
      const tasks = names.map((name, i) => ({
        id: `dev-${i}`, name, group: '开发', harness: i === 1 ? 'pi' : 'omp', taskType: 'normal',
        model: 'default', thinking: 'default', prompt: '核对开发环境', skill: null, cardStyle: { front: scenes[i % scenes.length] },
      }))
      fs.writeFileSync(server.storageFile, JSON.stringify({ tasks }))
      await server.restart()
      await openApp(page, server.baseURL)
      const items = page.getByTestId('task-item')
      await expect(items).toHaveCount(18)
      await expect(items.last()).toBeInViewport({ ratio: 1 })
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: info.outputPath('handheld-grid.png') })
      const columns = () => items.evaluateAll(rows => new Set(rows.map(row => row.getBoundingClientRect().x)).size)
      expect(await columns()).toBe(3)
      const more = page.getByRole('button', { name: `更多操作：${names[0]}` })
      const box = (await more.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      await more.tap()
      const sheet = page.getByRole('dialog', { name: 'Task 操作' })
      await expect(sheet.getByRole('heading', { name: names[0] })).toBeVisible()
      await page.screenshot({ path: info.outputPath('handheld-actions.png') })
      await page.keyboard.press('Escape')
      await expect(more).toBeFocused()
      await page.setViewportSize({ width: 320, height: 640 })
      await expect.poll(columns).toBe(2)
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: info.outputPath('handheld-narrow.png') })
      await page.getByRole('searchbox', { name: '搜索 Task' }).fill('开发')
      await page.getByRole('button', { name: /^筛选/ }).tap()
      await page.getByRole('combobox', { name: 'Harness' }).selectOption('pi')
      await page.getByRole('button', { name: '关闭筛选 Task' }).tap()
      await expect(items).toHaveCount(1)
      const chapter = page.locator('.task-chapter > summary')
      await chapter.tap()
      await switchToTaskList(page, true)
      await expect(items.first()).toBeHidden()
      await chapter.tap()
      await expect(items).toHaveCount(1)
      await expect(items).toContainText('前端开发')
      await items.getByText('查看配置与提示词').tap()
      await expect(items.getByTestId('task-linked-behavior')).toBeVisible()
      await expect(items.getByTestId('task-prompt-view')).toHaveText('核对开发环境')
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: info.outputPath('handheld-list.png') })
      await page.getByRole('button', { name: /^筛选/ }).tap()
      await page.getByRole('button', { name: '清除筛选' }).tap()
      await page.getByRole('button', { name: '关闭筛选 Task' }).tap()
      await expect(items).toHaveCount(18)
      await page.setViewportSize({ width: 1280, height: 800 })
      await expect(items.getByTestId('task-edit').first()).toBeVisible()
      await expect(page.getByRole('searchbox', { name: '搜索 Task' })).toHaveValue('')
    } finally {
      await server.cleanup()
    }
  })
})

for (const touch of [false, true]) {
  test.describe(touch ? '触屏' : '鼠标', () => {
    test.use({ hasTouch: touch, viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 800 } })

    test('Task 卡片正反面都能发起 Agent，管理按钮独立操作', async ({ page }, info) => {
      const server = await startServer({ taskBackgrounds: true })
      try {
        const preset = {
          harness: 'omp', taskType: 'normal', model: 'gpt-6.1-sol', thinking: 'high', group: '开发',
          skill: null, prompt: '',
        }
        const manager = { ...preset, id: 'manager', name: '流程管理', taskType: 'manager', harness: 'pi-durable', model: 'default', thinking: 'default' }
        fs.writeFileSync(server.storageFile, JSON.stringify({ tasks: [
          { ...preset, id: 'review', name: '代码审查', cardStyle: { front: 'starfield', back: 'starfield' } },
          { ...preset, id: 'release', name: '发布巡检', cardStyle: { front: 'unknown' } },
          { ...preset, id: 'swapped', name: '需求分析', cardStyle: { front: 'lights', back: 'default' } },
          { ...preset, id: 'long', name: '检查前端、后端和部署环境的全部依赖并生成可供复核的报告' },
          { ...manager, cardStyle: { front: 'starfield', back: 'starfield' } },
        ] }))
        async function openTasks() {
          await openApp(page, server.baseURL)
          await clickMainTab(page, 'task', touch)
        }
        await openTasks()
        const list = page.getByTestId('task-list')
        const review = list.locator('[data-task-id="review"]')
        const disabled = list.locator('[data-task-id="manager"]')
        const agent = page.getByTestId('agent-launch-dialog')
        const sheet = page.getByRole('dialog', { name: 'Task 操作' })
        const controls = touch ? sheet : review
        const more = review.getByRole('button', { name: '更多操作：代码审查' })
        const closeSheet = sheet.getByRole('button', { name: '关闭Task 操作' })
        async function checkBack(card: Locator, style: string) {
          if (touch) await card.getByRole('button', { name: /^更多操作：/ }).tap()
          const face = (touch ? sheet : card).locator('.task-card__back')
          await expect(face).toHaveAttribute('data-style', style)
          if (style === 'default') await expect(face.locator('.task-card__art')).toHaveCount(0)
          if (touch) await closeSheet.tap()
        }
        await expect(review.getByTestId('task-launch-agent')).toBeVisible()
        await expectNoHorizontalOverflow(page)
        const front = review.locator('.task-card__front')
        const back = controls.locator('.task-card__back')
        const movingStars = async () => [await playing(front), await back.count() > 0 && await playing(back)]
        await expect(front).toHaveAttribute('data-style', 'starfield')
        await checkBack(review, 'starfield')
        await expect(disabled.getByTestId('task-launch-agent')).toHaveCount(0)
        await expect(disabled).toContainText('不可发起')
        await expect(disabled.locator('.task-card__front')).toHaveAttribute('data-style', 'starfield')
        await checkBack(disabled, 'starfield')
        const release = list.locator('[data-task-id="release"]')
        const swapped = list.locator('[data-task-id="swapped"]')
        await expect(release.locator('.task-card__front')).toHaveAttribute('data-style', 'default')
        await checkBack(release, 'default')
        const fallback = release.locator('.task-card__front svg[data-landscape]')
        await expect(fallback).toBeVisible()
        const landscape = await fallback.getAttribute('data-landscape')
        const automatic = list.locator('[data-task-id="long"] .task-card__front svg[data-landscape]')
        await expect(automatic).toBeVisible()
        const assigned = await automatic.getAttribute('data-landscape')
        await expect(swapped.locator('.task-card__front')).toHaveAttribute('data-style', 'lights')
        await checkBack(swapped, 'default')
        await expect.poll(movingStars).toEqual([true, false])
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await expect.poll(movingStars).toEqual([false, false])
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await expect.poll(movingStars).toEqual([true, false])
        await list.screenshot({ path: info.outputPath('cards.png') })
        if (touch) await swapped.getByRole('button', { name: '更多操作：需求分析' }).tap()
        else await swapped.hover()
        await (touch ? sheet : swapped).getByTestId('task-edit').click({ trial: true })
        await (touch ? sheet : list).screenshot({ path: info.outputPath('light-back.png') })
        if (touch) await closeSheet.tap()
        await activate(disabled, touch)
        await expect(agent).toHaveCount(0)
        if (touch) {
          await expect(sheet).toContainText('不可发起：流程管理者')
          await expect(sheet.getByRole('button', { name: '发起 Agent' })).toHaveCount(0)
        }
        await activate((touch ? sheet : disabled).getByTestId('task-edit'), touch)
        await expect(page.getByTestId('task-name')).toHaveValue(manager.name)
        const picker = await openStyles(page, touch)
        await activate(picker.getByRole('button', { name: '背面', exact: true }), touch)
        await expect(picker.getByRole('button', { name: '星空', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect(picker.locator('.task-card--preview .task-card__back')).toContainText(manager.name)
        await activate(picker.getByRole('button', { name: '要塞', exact: true }), touch)
        await expect(picker.locator('.task-card--preview .task-card__back svg[data-landscape="fortress"]')).toBeVisible()
        await expectNoHorizontalOverflow(page)
        await picker.screenshot({ path: info.outputPath('back-preview.png') })
        await activate(picker.getByRole('button', { name: '完成', exact: true }), touch)
        await activate(page.getByTestId('task-cancel'), touch)
        expect((await server.getTasks()).tasks.find(task => task.id === manager.id)).toEqual({
          ...manager, cardStyle: { front: 'starfield', back: 'starfield' },
        })
        await activate(review.getByTestId('task-launch-agent'), touch)
        await expect(agent.getByTestId('task')).toHaveJSProperty('value', 'review')
        await activate(agent.getByTestId('agent-launch-close'), touch)
        if (touch) await more.tap()
        else await review.hover()
        const remove = controls.getByTestId('task-delete')
        if (touch) await remove.tap({ trial: true })
        else await remove.click({ trial: true })
        await expect.poll(movingStars).toEqual([false, true])
        await (touch ? sheet : list).screenshot({ path: info.outputPath('flipped.png') })
        await activate(remove, touch)
        await expect(page.getByTestId('task-delete-dialog')).toBeVisible()
        await expect(agent).toHaveCount(0)
        await activate(page.getByTestId('task-delete-cancel'), touch)
        if (touch) await more.tap()
        else await review.hover()
        await activate(controls.getByRole('button', { name: touch ? '调整分组' : /group：代码审查/ }), touch)
        await expect(page.getByRole('dialog', { name: '代码审查 · group' })).toBeVisible()
        await expect(agent).toHaveCount(0)
        await activate(page.getByRole('button', { name: '取消', exact: true }), touch)
        if (touch) await sheet.getByRole('button', { name: '发起 Agent' }).tap()
        else {
          await review.hover()
          await review.getByTestId('task-launch-agent').click()
        }
        await expect(agent.getByTestId('task')).toHaveJSProperty('value', 'review')
        await activate(agent.getByTestId('agent-launch-close'), touch)
        await switchToTaskList(page, touch)
        await expect(review.getByText('查看配置与提示词')).toBeVisible()
        if (touch) await release.getByRole('button', { name: '更多操作：发布巡检' }).tap()
        await activate((touch ? sheet : release).getByTestId('task-edit'), touch)
        const style = page.getByRole('button', { name: '选择卡面样式', exact: true })
        await expect(style).toContainText('unknown（背景不可用）')
        await page.getByTestId('task-name').fill('发布复查')
        await saveTask(page, touch)
        await expect(page.getByTestId('task-dialog')).toBeHidden()
        expect((await server.getTasks()).tasks.find(task => task.id === 'release')).toMatchObject({
          name: '发布复查', cardStyle: { front: 'unknown' },
        })
        await openTasks()
        await expect(page.getByRole('button', { name: '切换到列表视图' })).toBeVisible()
        await expect(fallback).toHaveAttribute('data-landscape', landscape!)
        await expect(automatic).toHaveAttribute('data-landscape', assigned!)
      } finally {
        await server.cleanup()
      }
    })
  })
}
