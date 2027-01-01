import { screen, within } from '@testing-library/react'

type MainTab = 'task' | 'dock' | 'agent' | 'viewer' | 'suite' | 'brick' | 'scheduler' | 'console' | 'behavior' | 'trigger' | 'service' | 'config' | 'security'
type Clicker = { click(target: HTMLElement): boolean | Promise<void> }

export function clickMainTab(user: Clicker, name: MainTab, scope: Pick<typeof screen, 'getByRole' | 'queryByRole'> = screen) {
  const nav = scope.queryByRole('navigation', { name: '主导航' })
  const tab = nav && within(nav).queryByRole('tab', { name })
  if (tab && !tab.closest('[inert]')) return user.click(tab)

  const expanded = user.click(scope.getByRole('button', { name: /^展开(更多入口|导航)$/ }))
  const select = () => user.click(within(scope.getByRole('navigation', { name: '主导航' })).getByRole('tab', { name }))
  // fireEvent 同步更新页面；userEvent 要等展开操作完成后再查询目标。
  return typeof expanded === 'boolean' ? select() : expanded.then<boolean | void>(select)
}
