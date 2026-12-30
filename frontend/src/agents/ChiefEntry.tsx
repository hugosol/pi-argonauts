import { useState } from 'react'
import { useIsMobile } from '../app/viewport'
import { NierButton } from '../app/NierButton'
import { AgentLaunchDialog } from './AgentLaunchDialog'
import { agentHistoryHref } from './AgentPanel'
import { openChiefAgent, type ConsoleAgent } from '../controllers/agentController'

/** Resolve on every click: another browser can acquire or remove the chief. */
export function ChiefEntry({ onConsoleLaunched }: { onConsoleLaunched: (agent: ConsoleAgent) => void }) {
  const mobile = useIsMobile()
  const [pending, setPending] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [feedback, setFeedback] = useState<{ failed: boolean; message: string; agentId?: string } | null>(null)

  async function open() {
    if (pending) return
    setPending(true)
    setFeedback(null)
    try {
      const result = await openChiefAgent()
      if (result.kind === 'absent') {
        setLaunching(true)
      } else if (result.kind === 'console') {
        onConsoleLaunched(result.agent)
      } else if (result.kind === 'located') {
        setFeedback({ failed: false, message: result.message })
      } else if (result.kind === 'unavailable') {
        setFeedback({ failed: true, message: result.message, agentId: result.agentId })
      } else {
        setFeedback({ failed: true, message: '当前 chief 正在启动或启动结果尚未确认；不会另建 Agent。' })
      }
    } catch {
      setFeedback({ failed: true, message: '无法确认当前 chief 或打开结果；不会另建 Agent。请检查服务后重试。' })
    } finally { setPending(false) }
  }

  return <>
    <NierButton className="console-chief" data-action="chief" title="chief" aria-disabled={pending} onClick={() => void open()} aria-busy={pending} aria-label="chief">
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <path d="M12 6v6l-6 5m6-5 6 5" /><circle cx="12" cy="12" r="2" />
        <circle cx="12" cy="4" r="2.3" /><circle cx="5" cy="19" r="2.3" /><circle cx="19" cy="19" r="2.3" />
      </svg>
      {!mobile && <span>{pending ? '正在打开…' : 'chief'}</span>}
    </NierButton>
    {feedback && <p className="chief-entry-feedback" role={feedback.failed ? 'alert' : 'status'}>
      {feedback.message}{feedback.agentId && <> <a href={agentHistoryHref(feedback.agentId)}>查看历史记录</a></>}
      {mobile && <NierButton variant="quiet" aria-label="关闭 chief 提示" onClick={() => setFeedback(null)}>关闭</NierButton>}
    </p>}
    {launching && <AgentLaunchDialog chief onConsoleLaunched={onConsoleLaunched} onClose={() => setLaunching(false)} />}
  </>
}
