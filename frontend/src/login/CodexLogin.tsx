import { useEffect, useRef, useState, type SubmitEvent } from 'react'
import { NierButton } from '../app/NierButton'
import { SecurityError } from '../security/api'
import { updateLogin } from './api'

const callback = 'http://localhost:1455/auth/callback'

type Attempt = { id?: string; timer?: number }

function cancel(attempt: Attempt) {
  window.clearTimeout(attempt.timer)
  if (attempt.id) void updateLogin({ action: 'cancel', id: attempt.id }).catch(() => {
    // Cancellation is best-effort when the browser or the session has already closed.
  })
}

export function CodexLogin({ configured, disabled, onDone }: {
  configured: boolean; disabled: boolean; onDone: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<Attempt | null>(null)
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')

  function dismiss() {
    const attempt = active.current
    active.current = null
    if (attempt) cancel(attempt)
    dialog.current?.close()
    setLink('')
    setError('')
  }

  useEffect(() => {
    window.addEventListener('pagehide', dismiss)
    return () => {
      window.removeEventListener('pagehide', dismiss)
      if (active.current) cancel(active.current)
      active.current = null
    }
  }, [])

  async function advance(attempt: Attempt, url?: string) {
    window.clearTimeout(attempt.timer)
    setBusy(true)
    try {
      const start = !attempt.id
      const result = await updateLogin(!attempt.id ? { action: 'codex' }
        : url ? { action: 'callback', id: attempt.id, url } : { action: 'poll', id: attempt.id })
      if (active.current !== attempt) {
        if (start && result.status === 'pending') cancel(result)
        return
      }
      if (result.status === 'done') {
        active.current = null
        dismiss()
        onDone()
        return
      }
      if (start) {
        attempt.id = result.id
        if (typeof result.url !== 'string' || !URL.canParse(result.url) || new URL(result.url).protocol !== 'https:') {
          throw new SecurityError('无法打开 Codex 授权地址，请重新登录。')
        }
        setLink(result.url)
        window.open(result.url, '_blank', 'noopener,noreferrer')
      }
      if (url) setSubmitted(true)
      attempt.timer = window.setTimeout(() => void advance(attempt), 1000)
    } catch (failure) {
      if (active.current !== attempt) return
      cancel(attempt)
      active.current = null
      setLink('')
      setError(failure instanceof SecurityError ? failure.message : '授权中断，请关闭窗口并刷新状态。')
    } finally {
      if (!active.current || active.current === attempt) setBusy(false)
    }
  }

  function start() {
    if (configured && !window.confirm('重新授权会替换当前 Codex 订阅，是否继续？')) return
    const attempt = {}
    active.current = attempt
    setSubmitted(false)
    dialog.current!.showModal()
    void advance(attempt)
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!active.current || busy || submitted) return
    const url = String(new FormData(event.currentTarget).get('callback')).trim()
    const params = url.startsWith(`${callback}?`) ? new URL(url).searchParams : null
    if (!params?.get('code') || !params.get('state')) {
      setError('请粘贴包含 code 和 state 的完整回调网址，不能只填授权码。')
      return
    }
    setError('')
    event.currentTarget.reset()
    void advance(active.current, url)
  }

  return <>
    <NierButton disabled={disabled} variant="primary" onClick={start}>{configured ? '重新授权 Codex' : '登录 Codex'}</NierButton>
    <dialog className="login-oauth" ref={dialog} aria-labelledby="codex-title" onCancel={event => { event.preventDefault(); dismiss() }}>
      <h2 className="inspector-bar" id="codex-title">Codex 订阅授权</h2>
      <div className="login-content">
        {link ? <>
          <p role="status">{submitted ? '已提交回调网址，正在等待授权结果。' : '请在授权页登录。完成后，这里会自动更新。'}</p>
          <a href={link} target="_blank" rel="noopener noreferrer">打开 Codex 授权页</a>
          {!submitted && <form className="login-stack nier-form" autoComplete="off" onSubmit={submit}>
            <strong>授权后仍在等待？</strong>
            <p>从授权页地址栏复制以 <code>{callback}</code> 开头的完整网址，包括问号后的内容。即使回调页面无法打开，也可以复制。请勿分享该网址。</p>
            <label>完整回调网址<input type="password" name="callback" autoComplete="off" required spellCheck={false} /></label>
            <NierButton type="submit" disabled={busy}>提交回调网址</NierButton>
          </form>}
        </> : !error && <p role="status">正在准备授权页……</p>}
        {error && <p role="alert" className="inspector-note">{error}</p>}
        <NierButton onClick={dismiss}>{!link && error ? '关闭' : '取消授权'}</NierButton>
      </div>
    </dialog>
  </>
}
