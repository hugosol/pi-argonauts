import { StrictMode, useState } from 'react'
import App from './App'
import { ConfigPanel } from '../config/ConfigPanel'
import { createSseSessionFeed } from '../sessions/sseSessionFeed'
import { createDockWatchFeed } from '../docks/dockWatch'
import type { BrowserLogin } from '../security/api'
import { LogoutButton } from '../security/LogoutButton'
import '../sessions/sessions.css'
import '../tasks/tasks.css'
import './workbench.css'
import '../agents/agent-launch.css'

export default function AuthenticatedApp({ login }: { login: BrowserLogin }) {
  const [feeds] = useState(() => login.configOnly ? null : {
    sessionFeed: createSseSessionFeed(), dockWatchFeed: createDockWatchFeed(),
  })
  return <StrictMode>
    {feeds ? <App login={login} {...feeds} /> : <main className="panel panel--wide layout-content">
      <div className="nier-toolbar">
        <span>{login.temporary ? '临时主界面登录 · 仅在本次服务运行期间有效' : '主界面已登录'}</span>
        <LogoutButton />
      </div>
      <ConfigPanel configOnly />
    </main>}
  </StrictMode>
}
