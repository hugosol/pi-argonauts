import { apiFetch } from '../security/client'
import type { Task } from './taskController'

export function behaviorTaskUse(task: Task | undefined): 'worker' | 'trigger-only' | null {
  if (task?.harness === 'pi-durable') {
    return task.taskType === 'normal' || task.taskType === 'chief' ? 'trigger-only' : null
  }
  return task?.taskType === 'normal' && (task.harness === 'pi' || task.harness === 'omp') ? 'worker' : null
}

export type Behavior = {
  group?: string | null
  id: string
  name: string
  visible: boolean
  when: string
  description: string
  input_rule: string
  output_rule: string
  task_id?: string
  map_file?: string
  script?: string
}

export const BEHAVIOR_TARGETS = [
  { kind: 'task', field: 'task_id', name: 'Task' },
  { kind: 'map', field: 'map_file', name: 'Map' },
  { kind: 'script', field: 'script', name: 'Script' },
] as const
export type BehaviorKind = typeof BEHAVIOR_TARGETS[number]['kind']

export function behaviorKind(behavior: Behavior | undefined): BehaviorKind | undefined {
  if (!behavior) return
  let bound: BehaviorKind | undefined
  for (const { kind, field } of BEHAVIOR_TARGETS) {
    const value = behavior[field]
    if (value == null) continue
    if (bound || typeof value !== 'string' || !value.trim()) return
    bound = kind
  }
  return bound
}

export type BehaviorProblem = { code: string; message: string; files: string[]; behavior_id?: string }
export type BehaviorCatalog = { behaviors: Behavior[]; problems?: BehaviorProblem[] }

function isBehavior(value: unknown): value is Behavior {
  if (typeof value !== 'object' || value === null) return false
  const behavior = value as Record<string, unknown>
  return typeof behavior.visible === 'boolean'
    && (behavior.group == null || (typeof behavior.group === 'string' && behavior.group.length > 0 && behavior.group.trim() === behavior.group))
    && ['id', 'name', 'when', 'description', 'input_rule', 'output_rule'].every(key => typeof behavior[key] === 'string')
}

function isBehaviorCatalog(value: unknown): value is BehaviorCatalog {
  if (typeof value !== 'object' || value === null || !('behaviors' in value) || !Array.isArray(value.behaviors) || !value.behaviors.every(isBehavior)) return false
  return !('problems' in value) || (Array.isArray(value.problems) && value.problems.every(problem => problem && typeof problem.code === 'string' && typeof problem.message === 'string' && Array.isArray(problem.files)))
}

export async function listBehaviors(signal?: AbortSignal): Promise<BehaviorCatalog> {
  const response = await apiFetch('/api/scheduler/behaviors', { signal })
  const value = await response.json()
  if (!response.ok) throw new Error(typeof value?.message === 'string' ? value.message : `共享 Behavior 目录读取失败：HTTP ${response.status}`)
  if (!isBehaviorCatalog(value)) throw new Error('共享 Behavior 目录响应无效。')
  return value
}

export type BehaviorRevision = { file: string; original: string }

export async function loadBehaviorDraft(id: string | null): Promise<{ id: string; content: string; revision: BehaviorRevision | null }> {
  const response = await apiFetch(id === null ? '/api/scheduler/behaviors/new' : '/api/scheduler/behaviors/edit', id === null ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.message ?? `Behavior 读取失败：HTTP ${response.status}`)
  const content = id === null ? value : value.content
  const { group: _group, ...fields } = content
  return { id: id === null ? '' : value.id, content: JSON.stringify(fields, null, 2), revision: id === null ? null : value.revision }
}

async function writeDefinition(url: string, payload: unknown, valid: (value: unknown) => boolean, label: string): Promise<unknown> {
  let response: Response
  let value: unknown
  try {
    response = await apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    value = await response.json()
  } catch {
    throw new Error(`无法确认${label}结果：未取得有效响应。请先核实当前定义，不要盲目重复提交；不会自动重试。`)
  }
  if (!response.ok) {
    throw new Error(typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string'
      ? value.message : `${label}失败：HTTP ${response.status}`)
  }
  if (!valid(value)) throw new Error(`无法确认${label}结果：响应无效。请先核实当前定义，不要盲目重复提交；不会自动重试。`)
  return value
}

export async function saveBehavior(draft: { id: string; content: string; revision: BehaviorRevision | null }): Promise<Behavior> {
  return await writeDefinition('/api/scheduler/behaviors/save', draft, isBehavior, 'Behavior 保存') as Behavior
}

export async function checkBehaviorDelete(id: string): Promise<{ id: string; revision: BehaviorRevision }> {
  const response = await apiFetch('/api/scheduler/behaviors/check-delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.message ?? `Behavior 引用检查失败：HTTP ${response.status}`)
  return value
}

export async function deleteBehavior(target: { id: string; revision: BehaviorRevision }): Promise<BehaviorCatalog> {
  return await writeDefinition('/api/scheduler/behaviors/delete', target, isBehaviorCatalog, 'Behavior 删除') as BehaviorCatalog
}

export async function updateBehaviorGroup(id: string, group: string | null): Promise<BehaviorRevision> {
  const response = await apiFetch(`/api/scheduler/behaviors/${encodeURIComponent(id)}/group`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group }) })
  const value = await response.json()
  if (!response.ok) throw new Error(value?.message ?? `分组保存失败：HTTP ${response.status}`)
  if (typeof value !== 'object' || value === null || (value.group ?? null) !== group || typeof value.revision?.file !== 'string' || typeof value.revision?.original !== 'string') throw new Error('无法确认分组保存结果：响应无效。请刷新核实。')
  return value.revision
}

