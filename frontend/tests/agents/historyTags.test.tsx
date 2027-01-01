import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { TagInput, TagList, toggleTag } from '../../src/agents/HistoryTags'

const library = [
  { name: 'Bug Fix', color: '#735214', count: 12 },
  { name: '后端', color: '#15534F', count: 4 },
  { name: '旧方案', color: '#254C76', count: 0 },
]

function Editor({ mode, initial = [], onDelete }: {
  mode: 'edit' | 'search'
  initial?: string[]
  onDelete?: (name: string) => Promise<void>
}) {
  const [selected, setSelected] = useState(initial)
  const [value, setValue] = useState('')
  return <>
    <TagInput mode={mode} label="历史标签" placeholder="标签" library={library} selected={selected} value={value}
      onChange={setValue} onSelect={(names, text) => { setSelected(names); setValue(text) }} onDelete={onDelete} />
    {mode === 'search' && <TagList tags={['后端']} library={library} onToggle={name => setSelected(toggleTag(selected, name))} />}
  </>
}

afterEach(() => { vi.restoreAllMocks() })

it('keeps a keyword for title and full-library toggles but consumes it for a chosen completion', async () => {
  const user = userEvent.setup()
  render(<Editor mode="search" />)
  const search = screen.getByRole('searchbox', { name: '历史标签' })
  await user.type(search, 'fIx{Enter}')
  expect(search).toHaveValue('fIx')
  expect(screen.queryByRole('button', { name: '移除标签 Bug Fix' })).toBeNull()
  await user.click(screen.getByRole('button', { name: '后端' }))
  expect(search).toHaveValue('fIx')
  await user.click(screen.getByRole('button', { name: '全部标签' }))
  expect(screen.getAllByRole('option')[0]).toHaveAccessibleName('后端')
  expect(screen.queryByRole('option', { name: '旧方案' })).toBeNull()
  await user.click(screen.getByRole('option', { name: '后端', selected: true }))
  expect(search).toHaveValue('fIx')
  expect(screen.queryByRole('button', { name: '移除标签 后端' })).toBeNull()
  await user.click(search)
  expect(screen.queryByRole('option', { name: '后端' })).toBeNull()
  await user.keyboard('{ArrowDown}{Enter}')
  expect(search).toHaveValue('')
  expect(screen.getByRole('button', { name: '移除标签 Bug Fix' })).toBeVisible()
  await user.type(search, '登录')
  await user.click(screen.getByRole('button', { name: '清空搜索' }))
  expect(search).toHaveFocus()
  expect(search).toHaveValue('')
  expect(screen.queryByRole('button', { name: '移除标签 Bug Fix' })).toBeNull()
})

it('adds literal drafts without guessing a completion and reuses only ASCII-equivalent names', async () => {
  const user = userEvent.setup()
  render(<Editor mode="edit" />)
  const input = screen.getByRole('combobox')
  await user.type(input, '  Fix  {Enter}  BUG fIX  {Enter}bug fix{Enter}')
  expect(screen.getByRole('button', { name: '移除标签 Fix' })).toBeVisible()
  expect(screen.getByRole('button', { name: '移除标签 Bug Fix' })).toBeVisible()
  expect(screen.queryByRole('button', { name: '移除标签 bug fix' })).toBeNull()
  await user.keyboard('Ä  B{Enter}ä  b{Enter}')
  expect(screen.getByText('Ä B')).toHaveTextContent('Ä  B', { normalizeWhitespace: false })
  expect(screen.getByText('ä b')).toHaveTextContent('ä  b', { normalizeWhitespace: false })
  await user.keyboard('{Backspace}')
  expect(screen.queryByText('ä b')).toBeNull()
  expect(screen.getByText('Ä B')).toBeVisible()
})

it('ignores composition keys and rejects a 33rd Unicode character without truncating the draft', async () => {
  const user = userEvent.setup()
  render(<Editor mode="edit" initial={['后端']} />)
  const input = screen.getByRole('combobox')
  await user.click(input)
  fireEvent.compositionStart(input)
  fireEvent.keyDown(input, { key: 'Backspace' })
  fireEvent.change(input, { target: { value: '输入中' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input).toHaveValue('输入中')
  expect(screen.getByRole('button', { name: '移除标签 后端' })).toBeVisible()
  fireEvent.compositionEnd(input)
  const limit = String.fromCodePoint(0x20000).repeat(32)
  await user.clear(input)
  await user.paste(limit + '末')
  await user.keyboard('{Enter}')
  expect(screen.getByRole('alert')).toHaveTextContent('32')
  expect(input).toHaveValue(limit + '末')
  await user.keyboard('{Backspace}{Enter}')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: `移除标签 ${limit}` })).toBeVisible()
})

it('confirms only unused library deletions and retains the draft after a concurrent assignment', async () => {
  const user = userEvent.setup()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const remove = vi.fn().mockRejectedValue(new Error('in use'))
  render(<Editor mode="edit" initial={['后端']} onDelete={remove} />)
  const input = screen.getByRole('combobox')
  await user.click(input)
  const options = screen.getAllByRole('option')
  expect(options[0]).toHaveAccessibleName('后端')
  expect(options[1]).toHaveAccessibleName('Bug Fix')
  expect(options[2]).toHaveAccessibleName('旧方案')
  expect(screen.queryByRole('button', { name: '删除标签 Bug Fix' })).toBeNull()
  await user.keyboard('{ArrowUp}{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  await user.keyboard('草稿')
  await user.click(screen.getByRole('button', { name: '全部标签' }))
  const deletion = screen.getByRole('button', { name: '删除标签 旧方案' })
  await user.click(deletion)
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('旧方案'))
  expect(remove).not.toHaveBeenCalled()
  await user.tab()
  await user.tab()
  expect(deletion).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(remove).toHaveBeenCalledWith('旧方案')
  expect(await screen.findByRole('alert')).toHaveTextContent('旧方案')
  expect(input).toHaveValue('草稿')
  expect(screen.getByRole('button', { name: '移除标签 后端' })).toBeVisible()
})
