import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { LaunchPicker, rememberLaunch } from '../../src/agents/LaunchPicker'
import type { Task } from '../../src/controllers/taskController'

const task: Task = {
  id: 'review', name: '审查', harness: 'omp', taskType: 'normal', model: 'default', thinking: 'default', skill: null, prompt: '',
}
const tasks: Task[] = [
  task,
  { ...task, id: 'test', name: '测试', harness: 'pi', group: 'Dev' },
  { ...task, id: 'plan', name: '规划', group: 'Analysis' },
  { ...task, id: 'fix', name: '修复', group: 'Dev' },
]
const docks = ['team/one', 'team/two', 'three', 'four'].map(id => ({ id, groupId: null, path: `C:\\private\\${id}` }))
const enabled = { disabled: false, prefilled: false }

function choices(group: string) {
  return within(screen.getByRole('group', { name: group })).getAllByRole('option')
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('发起记录按 Task 和 Dock 分别去重、限三项并过滤不可选项，不移动原分组或改变默认选择', async () => {
  const user = userEvent.setup()
  rememberLaunch('review', 'team/one')
  rememberLaunch('plan', 'team/two')
  rememberLaunch('test', 'three')
  rememberLaunch('fix', 'four')
  rememberLaunch('test', 'team/two')
  rememberLaunch('removed', 'team/two')
  const change = vi.fn()
  render(<>
    <LaunchPicker {...enabled} kind="task" items={tasks} value="review" onChange={change} />
    <LaunchPicker {...enabled} kind="dock" items={docks} value="team/one" onChange={change} />
  </>)
  await user.click(screen.getByRole('combobox', { name: 'Task' }))
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['最近使用', 'Analysis', 'Dev', '未分组'])
  expect(choices('最近使用')).toEqual([expect.objectContaining({ textContent: '测试pi' }), expect.objectContaining({ textContent: '修复omp' })])
  expect(choices('Dev').map(entry => entry.dataset.value)).toEqual(['test', 'fix'])
  expect(choices('未分组')[0]).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('combobox', { name: 'Dock' }))
  expect(screen.getAllByRole('listbox')).toHaveLength(1)
  expect(choices('最近使用').map(option => option.textContent)).toEqual(['team/two', 'four', 'three'])
  expect(choices('全部 Dock').map(option => option.textContent)).toEqual(docks.map(dock => dock.id))
  expect(change).not.toHaveBeenCalled()
  await user.click(choices('最近使用')[0])
  expect(change).toHaveBeenCalledWith('team/two')
})

it('Dock 按登记顺序分组，最近使用不移走原项，方向键跳过组名', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  const zulu = { id: 'g2', name: 'Zulu', style: 'diamond' } as const
  const alpha = { id: 'g1', name: 'Alpha', style: 'ring' } as const
  const grouped = [
    { ...docks[1], groupId: zulu.id, group: zulu }, { ...docks[0], groupId: zulu.id, group: zulu },
    { ...docks[2], groupId: alpha.id, group: alpha }, docks[3],
  ]
  rememberLaunch('review', 'three')
  render(<LaunchPicker {...enabled} kind="dock" items={grouped} value="team/one" onChange={change} />)
  const trigger = screen.getByRole('combobox', { name: 'Dock' })
  await user.click(trigger)
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['最近使用', '组：Zulu', '组：Alpha', '未分组'])
  expect(choices('最近使用')[0]).toHaveTextContent('three')
  expect(choices('组：Zulu').map(option => option.textContent)).toEqual(['team/two', 'team/one'])
  expect(choices('组：Zulu')[1]).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{ArrowDown}')
  expect(trigger).toHaveAttribute('aria-activedescendant', choices('组：Alpha')[0].id)
  expect(choices('组：Alpha')[0]).toHaveTextContent('three')
  await user.keyboard('{ArrowDown}{Enter}')
  expect(change).toHaveBeenCalledExactlyOnceWith('four')
})

it('候选换序后按 ID 确认原来的键盘目标，改绑或移除时不提交替代项', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  const field = (items: typeof docks) => <LaunchPicker {...enabled} kind="dock" items={items} value="three" onChange={change} />
  const { rerender } = render(field(docks))
  const trigger = screen.getByRole('combobox', { name: 'Dock' })
  trigger.focus()
  await user.keyboard('{Home}{ArrowDown}')
  const reordered = [docks[1], docks[3], docks[0], docks[2]].map(dock => ({ ...dock }))
  rerender(field(reordered))
  expect(trigger).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'team/two' }).id)
  await user.keyboard('{Enter}')
  expect(change).toHaveBeenCalledExactlyOnceWith('team/two')
  change.mockClear()
  await user.keyboard('{Home}')
  rerender(field([{ ...docks[1], path: 'D:/changed' }, docks[0], docks[2]]))
  await user.keyboard('{Enter}')
  expect(screen.getByRole('listbox')).toBeVisible()
  expect(trigger).not.toHaveAttribute('aria-activedescendant')
  await user.keyboard('{Home}{ArrowDown}')
  rerender(field([docks[2]]))
  await user.keyboard('{Enter}')
  expect(change).not.toHaveBeenCalled()
  await user.keyboard('{Home}{Enter}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(trigger).toHaveFocus()
})

it('候选只在后续批次时仍能显示目录类型，迟到的旧结果不能覆盖改绑后的图标', async () => {
  const user = userEvent.setup()
  const current = { ...docks[0], path: 'D:/rebound' }
  let resolveOld!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { resolveOld = resolve })
  let first = true
  vi.stubGlobal('fetch', async (url: string) => {
    if (first) {
      first = false
      return pending
    }
    const offset = Number(new URL(url, 'http://localhost').searchParams.get('offset'))
    const path = ['C:/skipped', 'C:/another', current.path][offset]
    return Response.json({ docks: path ? [{ path, repository: offset === 2, conflict: false }] : [] })
  })
  const change = vi.fn()
  const field = (dock: typeof current) => <LaunchPicker {...enabled} kind="dock" items={[dock]} value="" onChange={change} />
  const { rerender } = render(field(docks[0]))
  await user.click(screen.getByRole('combobox', { name: 'Dock' }))
  const option = () => screen.getByRole('option', { name: current.id })
  expect(option().querySelector('svg')).toHaveAttribute('data-kind', 'unknown')
  rerender(field(current))
  await waitFor(() => expect(option().querySelector('svg')).toHaveAttribute('data-kind', 'git'))
  await act(async () => resolveOld(Response.json({ docks: [{ path: docks[0].path, repository: false, conflict: false }] })))
  expect(option().querySelector('svg')).toHaveAttribute('data-kind', 'git')
  await user.click(option())
  expect(change).toHaveBeenCalledExactlyOnceWith(current.id)
})

it('键盘浏览不改选项；Escape 取消，Enter 确认，不误提交发起表单', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  const submit = vi.fn(event => event.preventDefault())
  render(<form onSubmit={submit}><LaunchPicker {...enabled} kind="task" items={tasks} value="plan" onChange={change} /></form>)
  const trigger = screen.getByRole('combobox', { name: 'Task' })
  await user.tab()
  await user.keyboard('{Enter}{ArrowDown}')
  expect(trigger).toHaveAttribute('aria-activedescendant', choices('Dev')[0].id)
  expect(choices('Analysis')[0]).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
  expect(change).not.toHaveBeenCalled()
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
  expect(change).toHaveBeenCalledExactlyOnceWith('test')
  expect(trigger).toHaveValue('plan')
  expect(submit).not.toHaveBeenCalled()
})

it('载入和空列表不允许误选；保留失效的入口 Dock ID，允许手动清除', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  const field = <LaunchPicker {...enabled} kind="dock" items={null} value="removed/dock" prefilled onChange={change} />
  const { rerender } = render(field)
  const trigger = screen.getByRole('combobox', { name: 'Dock' })
  expect(trigger).toBeDisabled()
  expect(trigger).toHaveAttribute('data-prefilled', 'true')
  rerender(<LaunchPicker {...enabled} kind="dock" items={docks} value="removed/dock" prefilled onChange={change} />)
  expect(trigger).toHaveTextContent('removed/dock')
  expect(trigger).toHaveAttribute('aria-invalid', 'true')
  await user.click(trigger)
  await user.click(screen.getByRole('option', { name: '清除选择' }))
  expect(change).toHaveBeenCalledExactlyOnceWith('')
  rerender(<LaunchPicker {...enabled} kind="dock" items={[]} value="" onChange={change} />)
  expect(trigger).toBeDisabled()
  expect(trigger).toHaveTextContent('尚未登记 Dock')
})

it('禁用浏览器存储时仍能正常选择并发起', async () => {
  const user = userEvent.setup()
  const blocked = () => { throw new DOMException('Storage denied', 'SecurityError') }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  rememberLaunch('review', 'team/two')
  const change = vi.fn()
  render(<LaunchPicker {...enabled} kind="dock" items={docks} value="" onChange={change} />)
  await user.click(screen.getByRole('combobox', { name: 'Dock' }))
  expect(screen.queryByRole('group', { name: '最近使用' })).not.toBeInTheDocument()
  await user.click(choices('全部 Dock')[0])
  expect(change).toHaveBeenCalledWith('team/one')
})

it('打开前的页面滚动延迟送达时，仍能选择可见的 Dock', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  render(<LaunchPicker {...enabled} kind="dock" items={docks} value="three" onChange={change} />)
  await user.click(screen.getByRole('combobox', { name: 'Dock' }))
  fireEvent.scroll(document)
  await user.click(screen.getByRole('option', { name: 'team/two' }))
  expect(change).toHaveBeenCalledExactlyOnceWith('team/two')
})

it('手机面板的取消只收起选择器，保留当前选择', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const user = userEvent.setup()
  const change = vi.fn()
  render(<LaunchPicker {...enabled} kind="task" items={tasks} value="review" onChange={change} />)
  const trigger = screen.getByRole('combobox', { name: 'Task' })
  await user.click(trigger)
  const panel = within(screen.getByRole('dialog', { name: '选择 Task' }))
  await user.keyboard('{ArrowUp}')
  await user.click(panel.getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveValue('review')
  expect(change).not.toHaveBeenCalled()
})
