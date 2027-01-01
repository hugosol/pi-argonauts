import type { DockSummary } from '../controllers/dockGitController'

export type DockKind = 'git' | 'worktree' | 'folder' | 'unknown'

export function dockKind(summary?: DockSummary): DockKind {
  if (!summary || summary.error) return 'unknown'
  return summary.linkedWorktree ? 'worktree' : summary.repository ? 'git' : 'folder'
}

/** 与 Agent 发起名称一致，取 Dock ID 的最后一个非空段。 */
export function dockDisplayName(dockId: string): string {
  const id = dockId.trim()
  const trimmed = id.replace(/[\\/]+$/, '')
  if (!trimmed) return id
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}
