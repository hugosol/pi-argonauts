import { useLayoutEffect, useRef, useState } from 'react'
import { NierButton } from '../app/NierButton'
import { useMobileBack } from '../app/useMobileBack'
import type { SessionTarget } from '../controllers/agentController'
import type { ConnectionStatus, SessionView } from './sessionFeed'
import type { Viewer } from './useViewer'

type Props = {
  target: SessionTarget
  session?: SessionView
  connection: ConnectionStatus
  mobile: boolean
  remove: Viewer['remove']
  dismiss: () => void
}

type Action = 'remove' | 'close'

function unavailable(connection: ConnectionStatus, session?: SessionView) {
  if (connection !== 'live') return '连接已中断，无法确认会话状态。'
  if (!session?.online) return '会话离线，无法关闭。'
  if (!session.canClose) return '当前终端不支持关闭此会话。'
}

export function ViewerRemoval({ target, session, connection, mobile, remove, dismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<Action | { error: string } | null>(null)
  const pending = typeof state === 'string'
  const reason = unavailable(connection, session)
  const cancel = () => { if (!pending) dismiss() }
  useMobileBack(mobile, cancel)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function confirm(action: Action) {
    setState(action)
    const error = await remove(target, action)
    if (error) setState({ error })
  }

  return <dialog className="dock-dialog nier-dialog dock-modal--native viewer-removal" ref={dialog}
    aria-labelledby="viewer-removal-title" aria-describedby="viewer-removal-detail"
    onCancel={event => { event.preventDefault(); cancel() }}>
    <h2 id="viewer-removal-title" className="dock-dialog__title">确认解除 view？</h2>
    <div id="viewer-removal-detail">
      <strong>{session?.displayName ?? target.displayName}</strong>
      <code>{target.harness.toUpperCase()} · {target.sessionId}</code>
      <p className="dock-dialog__hint">解除后将清空该会话的批注及回复草稿。<br />关闭会话将终止对应终端，保留历史记录。</p>
    </div>
    {!pending && reason && <p className="dock-dialog__hint" id="viewer-close-reason">{reason}</p>}
    {state && !pending && <p className="dock-error" role="alert">{state.error}</p>}
    <div className="dock-dialog__actions">
      <NierButton disabled={pending} onClick={cancel}>取消</NierButton>
      <NierButton disabled={pending} onClick={() => confirm('remove')}>{state === 'remove' ? '解除中…' : '仅解除'}</NierButton>
      <NierButton variant={session?.state === 'working' ? 'danger-confirm' : 'warning'}
        disabled={pending || !!reason} aria-describedby={!pending && reason ? 'viewer-close-reason' : undefined}
        onClick={() => confirm('close')}>{state === 'close' ? '关闭中…' : '解除并关闭 Agent 会话'}</NierButton>
    </div>
  </dialog>
}
