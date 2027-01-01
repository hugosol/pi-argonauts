import { useLayoutEffect, useRef, useState } from 'react'
import { ContextMeter, exactTokens } from '../agents/ContextMeter'
import { NierButton } from '../app/NierButton'
import { useToast, type ToastMessage } from '../app/Toast'
import { useMobileBack } from '../app/useMobileBack'
import type { SessionTarget } from '../controllers/agentController'
import { apiFetch } from '../security/client'
import type { SessionView } from './sessionFeed'
import type { Viewer } from './useViewer'
import './reader-context.css'

type Props = {
  target: SessionTarget
  selected: SessionView | undefined
  connected: boolean
  mobile: boolean
  usage: Viewer['contextUsage']
}

type Mode = 'default' | 'soft' | 'snapcompact'
const unknown: ToastMessage = { kind: 'error', text: '无法确认是否已发起压缩。请先核对会话，页面不会自动重试。' }

async function submitCompact({ harness, sessionId }: SessionTarget, mode: Mode): Promise<ToastMessage> {
  try {
    const response = await apiFetch('/api/sessions/compact', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ harness, sessionId, mode }),
      keepalive: true, signal: AbortSignal.timeout(30000),
    })
    const result: unknown = await response.json()
    if (!result || typeof result !== 'object' || !('status' in result)) return unknown
    const reason = 'reason' in result && typeof result.reason === 'string' ? result.reason : ''
    switch (result.status) {
      case 'submitted': return response.ok ? { kind: 'info', text: '已发起压缩。请在会话中查看后续变化。' } : unknown
      case 'rejected': return { kind: 'error', text: `压缩请求被拒绝。${reason}` }
      case 'unavailable': return { kind: 'error', text: `当前会话的压缩功能不可用。${reason}` }
      default: return unknown
    }
  } catch {
    return unknown
  }
}

export function ReaderContext(props: Props) {
  const { harness, sessionId } = props.target
  return <NativeContext key={`${harness}:${sessionId}`} {...props} />
}

function NativeContext({ target, selected, connected, mobile, usage }: Props) {
  const [phase, setPhase] = useState<'details' | 'confirm' | 'pending'>()
  const { toast, setToast } = useToast(true)
  const stale = !connected ? '连接中断' : !selected?.online ? '离线' : undefined
  const modes = selected?.compactModes
  const supported = target.harness === 'pi' ? modes?.includes('default') : modes?.includes('soft') && modes.includes('snapcompact')
  const compacting = !stale && selected?.compactStatus === 'compacting'
  const reason = stale ? `${stale}，无法确认会话状态。`
    : !supported ? '当前接入不支持压缩。'
    : compacting ? '上下文压缩中，暂不能再次压缩。'
    : phase === 'pending' ? '正在提交压缩请求。'
    : selected?.state === 'working' ? '会话工作中，请等待本轮结束。'
    : !selected?.state ? '正在同步会话状态。' : undefined
  const { tokens, contextWindow, provider, budget } = usage ?? {}
  const limit = budget ?? contextWindow
  const ratio = tokens !== undefined && limit !== undefined ? tokens / limit : 0
  const level = ratio >= 0.82 ? 'negative' : ratio >= 0.64 ? 'warning' : ratio >= 0.36 ? 'positive' : 'muted'
  const lastReport = stale && tokens !== undefined
  const caption = (lastReport ? '上次上报' : '当前占用') + (budget === undefined ? '' : ' / 预算')
  const status = lastReport ? (mobile ? '上次上报' : `${stale} · 上次上报`) : stale ? (mobile ? undefined : stale)
    : compacting ? '压缩中' : phase === 'pending' ? '提交中' : undefined
  const details = <>
    <dt>模型窗口</dt><dd>{exactTokens(contextWindow)}</dd>
    <dt>供应商</dt><dd>{provider ?? '未知'}</dd>
  </>

  async function confirm(mode: Mode) {
    setPhase('pending')
    setToast(await submitCompact(target, mode))
    setPhase(undefined)
  }

  function open() {
    setToast(null)
    setPhase(mobile ? 'details' : 'confirm')
  }

  return <div className="reader-context" data-level={level} data-stale={!!stale}>
    <ContextMeter tokens={tokens} contextWindow={limit} placeholder="--" hideLabel
      title={stale ? `上下文 · ${stale}` : '上下文'} caption={caption} status={status}
      onDetails={mobile && supported && phase !== 'pending' ? open : undefined}>
      {details}
    </ContextMeter>
    {!mobile && supported && <NierButton className="reader-compact" disabled={!!reason} title={reason} aria-description={reason}
      aria-haspopup="dialog" onClick={open}>compact</NierButton>}
    {(phase === 'confirm' || phase === 'details') && <CompactDialog key={phase} mobile={mobile} target={target} reason={reason}
      preview={phase === 'details'} proceed={() => setPhase('confirm')} cancel={() => setPhase(undefined)} confirm={confirm}>
      <dt>{caption}</dt><dd>{usage ? `${exactTokens(tokens)} / ${exactTokens(limit)}` : '--'}</dd>
      {details}
    </CompactDialog>}
    {toast}
  </div>
}

type DialogProps = Pick<Props, 'mobile' | 'target'> & {
  reason?: string
  preview: boolean
  proceed: () => void
  cancel: () => void
  confirm: (mode: Mode) => void
  children: React.ReactNode
}

function CompactDialog({ target, mobile, reason, preview, proceed, cancel, confirm, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<Mode>(target.harness === 'pi' ? 'default' : 'snapcompact')
  useMobileBack(mobile, cancel)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  return <dialog ref={dialog} className="dock-dialog nier-dialog dock-modal--native reader-compact-dialog"
    aria-labelledby="reader-compact-title" onCancel={event => { event.preventDefault(); cancel() }}>
    <h2 className="dock-dialog__title" id="reader-compact-title">{preview ? '上下文详情' : '压缩上下文'}</h2>
    <strong>{target.displayName}</strong>
    <dl>{children}</dl>
    {!preview && <>
      {target.harness === 'pi' ? <p className="dock-dialog__hint">使用 Pi 默认方式生成文字摘要，可能产生费用。</p>
        : <fieldset>
          <legend>压缩方式</legend>
          <label>
            <input type="radio" name="compact-mode" aria-label="SnapCompact" checked={mode === 'snapcompact'} onChange={() => setMode('snapcompact')} />
            <strong>SnapCompact</strong><span>将较早的对话归档为图片，后续模型需支持图片输入，可能产生费用。</span>
          </label>
          <label>
            <input type="radio" name="compact-mode" aria-label="Soft" checked={mode === 'soft'} onChange={() => setMode('soft')} />
            <strong>Soft</strong><span>生成文字摘要，可能产生模型调用费用。</span>
          </label>
        </fieldset>}
      <p className="dock-dialog__hint">压缩后仍可在「完整对话」中查看原始讨论。</p>
    </>}
    {reason && <p className="dock-dialog__hint" role="status">{reason}</p>}
    <div className="dock-dialog__actions">
      <NierButton onClick={cancel}>{preview ? '关闭' : '取消'}</NierButton>
      <NierButton variant="primary" disabled={!!reason} onClick={preview ? proceed : () => confirm(mode)}>
        {preview ? 'compact' : '确认压缩'}
      </NierButton>
    </div>
  </dialog>
}
