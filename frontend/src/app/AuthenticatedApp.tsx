import { StrictMode, useEffect, useState } from 'react'
import App from './App'
import { startStartup, type StartupProgress } from './startup'
import { StartupStatus } from './StartupStatus'
import { selectedHistoryAgentId } from '../agents/AgentPanel'
import { ConfigPanel } from '../config/ConfigPanel'
import type { SessionFeed } from '../sessions/sessionFeed'
import { createSseSessionFeed } from '../sessions/sseSessionFeed'
import { createDockWatchFeed } from '../docks/dockWatch'
import { selectedReaderLocation } from '../docks/reader/readerLocation'
import type { BrowserLogin } from '../security/api'
import { LogoutButton } from '../security/LogoutButton'
import '../sessions/sessions.css'
import '../tasks/tasks.css'
import './workbench.css'
import '../agents/agent-launch.css'

type Entry = StartupProgress
  | { kind: 'direct'; feed: SessionFeed }
  | { kind: 'ready'; feed: SessionFeed }

function MainInterface({ login }: { login: BrowserLogin }) {
  const [dockWatchFeed] = useState(() => createDockWatchFeed())
  const [entry, setEntry] = useState<Entry>(() => selectedReaderLocation() || selectedHistoryAgentId()
    ? { kind: 'direct', feed: createSseSessionFeed() }
    : { kind: 'checking' })
  const direct = entry.kind === 'direct'

  useEffect(() => {
    if (direct) return
    return startStartup(({ signal, ready, fail }) => {
      const feed = createSseSessionFeed()
      // Own the connection across App subscription changes, including StrictMode remounts.
      const release = feed.subscribe(() => {
        const snapshot = feed.getSnapshot()
        if (snapshot.connection === 'interrupted') return fail()
        if (snapshot.viewer && ready()) setEntry({ kind: 'ready', feed })
      })
      signal.addEventListener('abort', release, { once: true })
    }, setEntry)
  }, [direct])

  if (!direct && entry.kind !== 'ready') return <StartupStatus progress={entry} message="正在获取会话列表……" />
  return <StrictMode><App login={login} sessionFeed={entry.feed} dockWatchFeed={dockWatchFeed} /></StrictMode>
}

export default function AuthenticatedApp({ login }: { login: BrowserLogin }) {
  if (!login.configOnly) return <MainInterface login={login} />
  return <StrictMode>
    <main className="panel panel--wide layout-content">
      <div className="nier-toolbar">
        <span>{login.temporary ? '临时主界面登录 · 仅在本次服务运行期间有效' : '主界面已登录'}</span>
        <LogoutButton />
      </div>
      <ConfigPanel configOnly />
    </main>
  </StrictMode>
}
