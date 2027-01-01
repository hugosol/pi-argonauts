import { apiFetch } from '../security/client'

export type CheckState = 'unchecked' | 'passed' | 'failed' | 'blocked' | 'invalid'
export const brickCheckLabels: Record<CheckState, string> = {
  unchecked: '未检测', passed: '已知检查项通过', failed: '检测失败', blocked: '依赖未满足', invalid: '检查项有误',
}
export type Dependency = {
  key: string
  entry: string
  checkParams: string[] | null
  expectPattern: string | null
  required: boolean
  dependencies: string[]
  sources: string[]
  thirdParty: boolean
  state: CheckState
  message: string | null
  stdout: string
  stderr: string
}
export type BrickCheck = { id: string; name: string; dependencies: string[]; issues: string[]; state: CheckState }
export type EnvironmentSnapshot = {
  running: boolean
  checkedAt: number | null
  confirmation: string | null
  dependencies: Dependency[]
  bricks: BrickCheck[]
  errors: string[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string')
const isState = (value: unknown): value is CheckState =>
  value === 'unchecked' || value === 'passed' || value === 'failed' || value === 'blocked' || value === 'invalid'

function isDependency(value: unknown): value is Dependency {
  return isObject(value) && typeof value.key === 'string' && typeof value.entry === 'string' &&
    (value.checkParams === null || isStringArray(value.checkParams)) &&
    (value.expectPattern === null || typeof value.expectPattern === 'string') &&
    typeof value.required === 'boolean' && isStringArray(value.dependencies) &&
    isStringArray(value.sources) && typeof value.thirdParty === 'boolean' &&
    isState(value.state) && (value.message === null || typeof value.message === 'string') &&
    typeof value.stdout === 'string' && typeof value.stderr === 'string'
}

function isBrickChecks(value: unknown): value is BrickCheck[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  for (const item of value) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.name !== 'string' ||
        !isStringArray(item.dependencies) || !isStringArray(item.issues) || !isState(item.state)) return false
    ids.add(item.id)
  }
  return true
}

export function needsConfirmation(item: Dependency) {
  return item.thirdParty && item.checkParams !== null && item.state !== 'invalid'
}

function isSnapshot(value: unknown): value is EnvironmentSnapshot {
  return isObject(value) && typeof value.running === 'boolean' &&
    (value.checkedAt === null || (typeof value.checkedAt === 'number' && Number.isFinite(new Date(value.checkedAt).getTime()))) &&
    (value.confirmation === null || typeof value.confirmation === 'string') &&
    Array.isArray(value.dependencies) && value.dependencies.every(isDependency) &&
    value.dependencies.some(needsConfirmation) === (value.confirmation !== null) &&
    isBrickChecks(value.bricks) && isStringArray(value.errors)
}

export async function requestEnvironment(request: { signal: AbortSignal } | { confirmation: string | null }): Promise<EnvironmentSnapshot | 'forbidden'> {
  const check = 'confirmation' in request
  let response: Response
  try {
    response = await apiFetch(check ? '/api/config/environment/check' : '/api/config/environment', {
      cache: 'no-store', redirect: 'error',
      ...(check ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: request.confirmation }),
      } : { signal: request.signal }),
    })
  } catch {
    throw new Error(check ? '无法确认是否已开始检测，请重新读取状态。' : '无法读取环境依赖。')
  }
  if (response.status === 403) return 'forbidden'
  const value: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(isObject(value) && typeof value.message === 'string' && value.message
      ? value.message : `环境检测请求失败：HTTP ${response.status}`)
  }
  if (!isSnapshot(value)) throw new Error('环境检测响应无效。')
  return value
}
