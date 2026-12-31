import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'

import { StartupStatus } from './app/StartupStatus'
import { bindViewport } from './app/viewport'
import { observeLogin } from './security/login'
import './app/styles.css'
import './app/nier.css'
import './app/inspector.css'
import './security/security.css'

const AuthenticatedApp = lazy(() => import('./app/AuthenticatedApp'))

const root = document.getElementById('root')
if (!root) {
  throw new Error('缺少 #root 挂载点')
}

function migrateConsoleStorage() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!/^orchestrate(?:\.(?:desktop-panel|drawer-height)$|:(?:pending|approval-intents):)/.test(key)) continue
      const target = 'console' + key.slice('orchestrate'.length)
      const value = localStorage.getItem(key)
      if (value === null || localStorage.getItem(target) !== null) continue
      localStorage.setItem(target, value)
      localStorage.removeItem(key)
    }
  } catch { /* Storage may be blocked or full. Keep unmoved entries for the next load. */ }
}

bindViewport()
const page = createRoot(root)
const loading = <StartupStatus progress={{ kind: 'checking' }} message="正在加载主界面……" />
observeLogin(state => {
  if (state.kind === 'ready') {
    migrateConsoleStorage()
    page.render(<Suspense fallback={loading}>
      <AuthenticatedApp key={state.login.id} login={state.login} />
    </Suspense>)
    return
  }
  if (state.kind !== 'out') {
    page.render(<StartupStatus progress={state} message="正在确认登录状态……" />)
    return
  }
  page.render(<main className="panel login-page">
    <section className="nier-sheet">
      <h1>登录 Pi-Argonauts</h1>
      {state.message && <p className="inspector-note" role="alert">{state.message}</p>}
      <p>请打开本机终端提供的一次性登录链接。链接在 10 分钟内有效，只能使用一次。</p>
      <p>需要新链接？在运行 Pi-Argonauts 的终端输入 <code>login</code>，或在已登录浏览器的「安全」页面生成。</p>
    </section>
  </main>)
})
