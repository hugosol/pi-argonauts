import { NierButton } from './NierButton'
import { MAX_STARTUP_RETRIES, type StartupProgress } from './startup'

export function StartupStatus({ progress, message }: { progress: StartupProgress; message: string }) {
  return <main className="panel login-page">
    <section className="nier-sheet">
      {progress.kind === 'failed' ? <>
        <p role="alert">无法连接服务端，请检查服务是否正在运行。</p>
        <NierButton variant="primary" onClick={progress.reconnect}>重新连接</NierButton>
      </> : <p role="status">{progress.kind === 'checking' ? message
        : `连接服务端失败，正在重试（${progress.retry}/${MAX_STARTUP_RETRIES}）……`}</p>}
    </section>
  </main>
}
