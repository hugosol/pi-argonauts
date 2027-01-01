import { useState } from 'react'
import { NierButton } from '../app/NierButton'
import { logout } from './api'

export function LogoutButton({ all = false }: { all?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    if (all && !window.confirm('撤销所有浏览器登录（包括当前登录）和浏览器签发的未用链接？主界面 API Token 不受影响。')) return
    setBusy(true)
    setError('')
    try {
      await logout(all)
    } catch {
      setError('无法确认退出结果。请检查服务连接后重试。')
      setBusy(false)
    }
  }
  return <>
    <NierButton disabled={busy} variant={all ? 'danger' : 'secondary'} onClick={submit}>
      {all ? '撤销全部浏览器登录' : '退出当前登录'}
    </NierButton>
    {error && <span role="alert">{error}</span>}
  </>
}
