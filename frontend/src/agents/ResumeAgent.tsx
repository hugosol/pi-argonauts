import { useState } from 'react'
import { NierButton } from '../app/NierButton'
import { resumeAgent, type AgentResumeResult, type NativeRecordSelector } from '../controllers/agentController'
import { CommandIcon } from './AgentArt'

export function ResumeAgent({ record, disabled = false, onRestored }: {
  record: NativeRecordSelector
  disabled?: boolean
  onRestored: (sessionId: string) => void
}) {
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<AgentResumeResult | null>(null)
  async function resume() {
    if (pending || disabled) return
    setPending(true)
    setResult(null)
    try {
      const receipt = await resumeAgent(record)
      setResult(receipt)
      if (!receipt.failed) onRestored(receipt.sessionId)
    } catch {
      setResult({ failed: true, message: '无法获取恢复结果，请先检查 Herdr，避免重复启动。' })
    } finally { setPending(false) }
  }
  return <>
    <NierButton className="history-resume" disabled={pending || disabled} onClick={() => void resume()}><CommandIcon action="resume" />{pending ? '正在恢复…' : 'Resume'}</NierButton>
    {result?.stages && <p>{result.stages}</p>}
    {result && <p role={result.failed ? 'alert' : 'status'}>{result.message}</p>}
  </>
}
