import type { SessionView } from './sessionFeed'

/** 同一状态保持服务端的登记顺序。离线的最后上报值不参与在线分组。 */
export function groupSessions(sessions: SessionView[]) {
  const waiting: SessionView[] = []
  const working: SessionView[] = []
  const idle: SessionView[] = []
  const syncing: SessionView[] = []
  const offline: SessionView[] = []
  for (const session of sessions) {
    if (!session.online) offline.push(session)
    else if (session.state === 'awaiting-input') waiting.push(session)
    else if (session.state === 'working') working.push(session)
    else if (session.state === 'idle') idle.push(session)
    else syncing.push(session)
  }
  return { waiting, online: working.concat(idle, syncing), offline }
}

export type SessionGroup = 'waiting' | 'online' | 'offline'
