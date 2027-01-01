import { useMemo } from 'react'
import { Folder, GitBranch, X } from 'lucide-react'
import { NierButton } from '../app/NierButton'
import type { SessionTarget } from '../controllers/agentController'
import type { DockKind } from '../docks/dockDisplay'
import type { ConnectionStatus } from './sessionFeed'
import type { Viewer } from './useViewer'
import { useViewerDocks } from './useViewerDocks'
import { STATE_LABELS } from './SessionsPanel'

const labels = { ...STATE_LABELS, 'awaiting-input': '等待输入', syncing: '同步中', offline: '未接入' }

const dockIcons = {
  folder: { Icon: Folder, label: '普通目录' },
  git: { Icon: GitBranch, label: 'Git 主工作树' },
  worktree: { Icon: GitBranch, label: '关联工作树' },
  unknown: { Icon: Folder, label: 'Dock 类型未知' },
}

function ViewerDockIcon({ kind }: { kind: DockKind }) {
  const { Icon, label } = dockIcons[kind]
  return <Icon size={15} data-kind={kind} role="img" aria-label={label} />
}

type Props = {
  viewer: Viewer
  connection: ConnectionStatus
  remove: (target: SessionTarget) => void
  close?: () => void
}

export function ViewerList({ viewer, connection, remove, close }: Props) {
  const { sections, selected } = viewer
  const directories = useMemo(() => {
    const paths: string[] = []
    for (const section of sections) {
      for (const row of section.rows) if (row.cwd) paths.push(row.cwd)
    }
    return paths
  }, [sections])
  const docks = useViewerDocks(directories)
  const stale = connection !== 'live'

  return <>
    {stale && <p className="viewer-list-warning" role="status">连接中断，分区可能已过期。</p>}
    {sections.map(({ label, rows }) => <section className="viewer-group" key={label} aria-label={label}>
      <h3>{label}<span>{rows.length}</span></h3>
      {rows.map(({ target, name, cwd, state }) => {
        const dock = cwd ? docks.get(cwd) : undefined
        return <div className="session-reader-item" key={`${target.harness}:${target.sessionId}`}>
          <NierButton variant="quiet" data-session-id={target.sessionId} data-harness={target.harness}
            aria-current={target === selected ? 'page' : undefined} onClick={() => { close?.(); viewer.select(target) }}>
            <strong title={name}>{name}</strong>
            <span className="viewer-item-meta">
              {dock && <span className="viewer-item-dock" title={dock.title}>
                {dock.kind && <ViewerDockIcon kind={dock.kind} />}
                <span>{dock.name}</span>
              </span>}
              <span className="viewer-item-state" data-state={stale ? undefined : state}>
                {stale ? '状态未知' : labels[state]}
              </span>
            </span>
          </NierButton>
          <NierButton variant="quiet" aria-label={`移出 ${name}`} title="从 viewer 移出" onClick={() => remove(target)}>
            <X size={17} aria-hidden="true" />
          </NierButton>
        </div>
      })}
    </section>)}
  </>
}
