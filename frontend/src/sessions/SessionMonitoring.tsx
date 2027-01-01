import { useEffect, useState } from 'react'
import { Power } from 'lucide-react'

import { NierButton } from '../app/NierButton'
import {
  COUNTDOWN_ACTIVE, NOT_ELIGIBLE, UNKNOWN_SESSION, cancelShutdown, setMonitoring,
  type MonitoringResult,
} from '../controllers/shutdownController'
import type { SessionFeedSnapshot, SessionView } from './sessionFeed'

type ClearStatus = 'idle' | 'clearing' | 'cleared' | 'refused' | 'unconfirmed'
type Commands = Record<string, MonitoringResult | 'pending'>

export type Monitoring = {
  members: Set<string>
  locked: boolean
  blocked: boolean
  commands: Commands
  clearing: ClearStatus
  toggle: (agentId: string, selected: boolean) => Promise<void>
  clear: () => Promise<void>
}

/** 选中态只读观察流；HTTP 回执只用来说明这次命令是否被接受。 */
export function useMonitoring({ shutdown, sessions }: SessionFeedSnapshot): Monitoring {
  const [commands, setCommands] = useState<Commands>({})
  const [clearing, setClearing] = useState<ClearStatus>('idle')
  const members = new Set(shutdown.monitoredAgentIds)
  const locked = shutdown.phase === 'counting-down' || shutdown.phase === 'executing'
  const blocked = members.size > 0 && sessions.some(session =>
    members.has(session.agentId) && (!session.online || session.state !== 'awaiting-input'))

  useEffect(() => {
    setCommands(current => {
      const accepted = Object.keys(current).filter(id => {
        const command = current[id]
        return command !== 'pending' && command.kind === 'accepted'
      })
      if (!accepted.length) return current
      const next = { ...current }
      for (const id of accepted) delete next[id]
      return next
    })
  }, [shutdown])

  async function toggle(agentId: string, selected: boolean) {
    setClearing('idle')
    setCommands(current => ({ ...current, [agentId]: 'pending' }))
    const result = await setMonitoring(agentId, selected)
    setCommands(current => ({ ...current, [agentId]: result }))
  }

  async function clear() {
    setClearing('clearing')
    const result = await cancelShutdown()
    setClearing(result.kind === 'cancelled' ? 'cleared' : result.kind)
  }

  return { members, locked, blocked, commands, clearing, toggle, clear }
}

const clearMessages = {
  cleared: '服务端已确认这次取消，监听和关机安排以最新快照为准。',
  refused: '服务端拒绝取消，电脑仍可能按当前安排关闭。',
  unconfirmed: '清空未确认，电脑仍可能关机。页面不会自动重发。',
}

export function MonitoringBar({ monitoring }: { monitoring: Monitoring }) {
  const { members, locked, clearing, clear } = monitoring
  return <>
    {members.size > 0 && <section className="monitoring-bar" data-testid="monitoring-bar" aria-label="完成后关机监听">
      <p data-testid="monitoring-summary">
        正在监听 {members.size} 个 Agent。{!locked && '所有被监听会话都在线并等待用户输入后，开始关机倒计时。'}
      </p>
      {!locked && <NierButton data-testid="monitoring-clear" disabled={clearing === 'clearing'} onClick={() => void clear()}>
        {clearing === 'clearing' ? '正在清空…' : '取消关机并清空监听'}
      </NierButton>}
    </section>}
    {clearing !== 'idle' && clearing !== 'clearing' && <p className="monitor-status" data-testid="monitoring-clear-status"
      data-outcome={clearing} role="status">{clearMessages[clearing]}</p>}
  </>
}

function commandMessage(result: MonitoringResult) {
  if (result.kind === 'accepted') return '服务端已接受这次监听命令，选中状态以最新快照为准。'
  if (result.kind === 'unconfirmed') return '未确认：没有收到服务端的答复，页面不会自动重发。'
  switch (result.code) {
    case NOT_ELIGIBLE: return '服务端拒绝：该会话当前不在线或不在工作中，不能开始监听。'
    case COUNTDOWN_ACTIVE: return '服务端拒绝：已有活动倒计时，期间不接受新增监听。'
    case UNKNOWN_SESSION: return '服务端拒绝：该会话尚未注册。'
    default: return '服务端拒绝了这次监听命令。'
  }
}

export function MonitorControl({ monitoring, session, expanded }: {
  monitoring: Monitoring
  session: SessionView
  expanded: boolean
}) {
  const { members, locked, blocked, commands, toggle } = monitoring
  const { agentId, online, state } = session
  const selected = members.has(agentId)
  if (locked || (!selected && !(expanded && online && state === 'working'))) return null
  const command = commands[agentId]
  return <div className="session-monitor">
    {selected && <span><Power size={15} aria-hidden="true" />完成后关机：监听中</span>}
    <NierButton data-testid="monitor-button" data-selected={selected} aria-pressed={selected}
      disabled={command === 'pending'} onClick={() => void toggle(agentId, !selected)}>
      {selected ? '撤销监听' : '完成后关机'}
    </NierButton>
    {selected && online && state === 'awaiting-input' && <p data-testid="monitor-note" role="status">
      {blocked ? '正在等待其他被监听会话。' : '所有被监听会话都已等待用户输入，正在等待服务端安排关机。'}
    </p>}
    {command && command !== 'pending' && <p className="monitor-status" data-testid="monitor-status"
      data-outcome={command.kind === 'rejected' ? 'refused' : command.kind}
      data-code={command.kind === 'rejected' ? command.code : undefined} role="status">{commandMessage(command)}</p>}
  </div>
}
