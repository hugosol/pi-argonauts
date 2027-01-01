import { createContext, useContext } from 'react'
import { NierButton } from '../app/NierButton'

export const OpenModelLogin = createContext<((provider?: string) => boolean) | null>(null)

export function ModelLoginRecovery({ code, model, onClose }: { code: string; model?: string; onClose?: () => void }) {
  const open = useContext(OpenModelLogin)
  if (!open || !(code.startsWith('auth-') || code === 'durable-not-configured')) return null
  const provider = model?.includes('/') ? model.split('/', 1)[0] : undefined
  return <>
    {' '}{provider ? `服务商：${provider}。` : model && `模型：${model}。`}登录后请手动重试。{' '}
    <NierButton onClick={() => { if (open(provider)) onClose?.() }}>前往 Login</NierButton>
  </>
}
