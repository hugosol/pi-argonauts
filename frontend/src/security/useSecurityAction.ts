import { useCallback, useState } from 'react'
import { SecurityError } from './api'

export function useSecurityAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async (action: () => Promise<void>, signal?: AbortSignal) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof SecurityError
        ? failure.message : '请求未完成，请检查服务连接。')
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }, [])
  return { busy, error, run }
}
