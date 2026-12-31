export const MAX_STARTUP_RETRIES = 5

export type StartupProgress =
  | { kind: 'checking' }
  | { kind: 'retrying'; retry: number }
  | { kind: 'failed'; reconnect: () => void }

type Attempt = { signal: AbortSignal; ready: () => boolean; fail: () => void }

/** Each stage owns its timer. A successful stream stays connected until disposal. */
export function startStartup(attempt: (controls: Attempt) => void, report: (progress: StartupProgress) => void) {
  let timer: number
  let current: AbortController | undefined

  function connect(retry: number) {
    const controller = new AbortController()
    current = controller
    const { signal } = controller
    let settled = false

    function settle() {
      if (settled || signal.aborted) return false
      settled = true
      window.clearTimeout(timer)
      return true
    }

    function fail() {
      if (!settle()) return
      controller.abort()
      if (retry === MAX_STARTUP_RETRIES) {
        report({ kind: 'failed', reconnect: () => {
          if (current === controller) connect(0)
        } })
      } else {
        report({ kind: 'retrying', retry: retry + 1 })
        timer = window.setTimeout(() => connect(retry + 1), 2000)
      }
    }

    if (retry === 0) report({ kind: 'checking' })
    timer = window.setTimeout(fail, 5000)
    attempt({ signal, ready: settle, fail })
  }

  connect(0)
  return () => {
    window.clearTimeout(timer)
    current?.abort()
    current = undefined
  }
}
