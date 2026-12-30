import { SecurityError } from '../security/api'
import { apiFetch } from '../security/client'

export type Mode = 'managed' | 'borrowed'
export type Provider = {
  id: string
  name: string
  apiKey: boolean
  credential: 'api_key' | 'oauth' | null
  models: string[]
}
export type LoginStatus = {
  mode: Mode
  pendingMode: Mode | null
  local: boolean
  canSwitch: boolean
  authFile: string | null
  providers: Provider[]
  problem: string | null
}
export type LoginAction =
  | { action: 'mode'; mode: Mode }
  | { action: 'key'; provider: string; key: string; accountId?: string; gatewayId?: string }
  | { action: 'logout'; provider: string }
  | { action: 'test'; provider: string; model: string }

type AuthorizationAction =
  | { action: 'codex' }
  | { action: 'poll' | 'cancel'; id: string }
  | { action: 'callback'; id: string; url: string }

type Reply = { status: 'done' } | { status: 'pending'; id: string; url?: string }

async function request(action?: LoginAction | AuthorizationAction, signal?: AbortSignal) {
  const response = await apiFetch('/api/model-login', action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action), keepalive: action.action === 'cancel', signal,
  } : { signal })
  const body = await response.json()
  if (!response.ok) throw new SecurityError(typeof body?.message === 'string' ? body.message : `请求失败（HTTP ${response.status}）。`)
  return body
}

function isProvider(item: Provider) {
  return item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.apiKey === 'boolean' &&
    (item.credential === null || item.credential === 'api_key' || item.credential === 'oauth') &&
    Array.isArray(item.models) && item.models.every(model => typeof model === 'string')
}

export async function getLoginStatus(signal?: AbortSignal): Promise<LoginStatus> {
  const body = await request(undefined, signal)
  if (!(body?.mode === 'managed' || body?.mode === 'borrowed') ||
      !(body.pendingMode === null || body.pendingMode === 'managed' || body.pendingMode === 'borrowed') ||
      typeof body.local !== 'boolean' || typeof body.canSwitch !== 'boolean' ||
      !(body.authFile === null || typeof body.authFile === 'string') || !(body.problem === null || typeof body.problem === 'string') ||
      !Array.isArray(body.providers) || !body.providers.every(isProvider)) throw new SecurityError('无法确认模型服务登录状态。')
  return body
}

export async function updateLogin(action: LoginAction | AuthorizationAction): Promise<Reply> {
  const body = await request(action)
  if (body?.status === 'done') return body
  if (body?.status === 'pending' && typeof body.id === 'string' && body.id &&
      (action.action === 'codex' || ('id' in action && action.id === body.id))) return body
  throw new SecurityError('无法确认操作结果，请刷新状态。')
}
