import { apiFetch } from '../security/client'

export type SuiteType = 'system' | 'common' | 'feature'
type Definition<Mode extends 'on' | 'only' | undefined> = {
  name: string
  icon?: string
  description?: string
  bricks?: string[]
  skills: string[]
  extensions: string[]
} & (
  { harness: 'omp' } |
  { harness: 'pi'; prompts: string[] } & (Mode extends undefined ? { codemode?: never } : { codemode: Mode })
)
export type SuiteDefinition = Definition<'on' | 'only' | undefined>
export type Suite = { id: string } & (
  { suiteType: 'feature' } & Definition<'on' | 'only'> |
  { suiteType: 'system' | 'common' } & Definition<undefined>
)
export const harnessLabels = { omp: 'OMP', pi: 'Pi' } as const

export function suiteOption(suite: Suite) {
  return `${suite.name} · ${harnessLabels[suite.harness]} · ${suite.id}`
}

const pathResources = ['skills', 'extensions', 'prompts'] as const
export const nativeResources = { mcp: 'mcpServers', lsp: 'lspServers', dap: 'dapAdapters' } as const
const nativeMaps = Object.values(nativeResources)
type Resources<Path, Native> = Record<typeof pathResources[number], Path[]> & Record<typeof nativeMaps[number], Record<string, Native>>
type NativeConfig = Record<string, unknown>

export const brickSourceLabels = { upstream: '原始仓库', adaptation: '二次开发' } as const
type BrickSource = { role: keyof typeof brickSourceLabels; url: string }
export type Brick = Resources<string, NativeConfig> & {
  id: string
  name: string
  brickType: 'builtin' | 'feature'
  condition?: string
  description?: string
  icon?: string
  sources: BrickSource[]
  harnesses: Suite['harness'][]
  suites: string[]
}
export type BrickList = { bricks: Brick[]; errors: { id: string; message: string; suites: string[] }[] }
export type DefinitionIssues = { suites: SuiteList['errors']; bricks: BrickList['errors'] }

type NativeNames = Record<string, Partial<Record<'mcp' | 'lsp' | 'dap', string[]>>>
export type SuiteList = {
  suites: Suite[]
  nativeNames?: NativeNames
  errors: { id: string; message: string }[]
}
export const nativeFiles = ['mcp.json', 'lsp.json', 'dap.json'] as const
export type SuiteFile = 'suite.json' | typeof nativeFiles[number]
type Package<Hash> = { id: string; files: Partial<Record<SuiteFile, { text: string; hash: Hash }>> }
export type ResourceOrigin = { suiteId: string; brickId?: string; condition?: string }
export type Composition = Resources<ResourceOrigin & { path: string }, ResourceOrigin & { config: NativeConfig }>
export type SuitePackage = Package<string> & {
  files: { 'suite.json': { text: string; hash: string } }
  suiteType: SuiteType
  composition?: Composition
  effectiveComposition?: Composition
  brickError?: string
}
export type SuiteChanges = Package<string | null>

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string')

function isBrickSource(value: unknown): value is BrickSource {
  return isObject(value) && typeof value.role === 'string' && Object.hasOwn(brickSourceLabels, value.role)
    && typeof value.url === 'string' && /^https?:\/\/[^/\\\s]/i.test(value.url) && !!URL.parse(value.url)?.hostname
}

function isBrick(value: unknown): value is Brick {
  return isObject(value) && typeof value.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(value.id)
    && typeof value.name === 'string' && !!value.name.trim()
    && (value.brickType === 'builtin' || value.brickType === 'feature') && isCondition(value.condition)
    && (value.description === undefined || typeof value.description === 'string')
    && (value.icon === undefined || typeof value.icon === 'string')
    && Array.isArray(value.sources) && value.sources.every(isBrickSource)
    && Array.isArray(value.harnesses) && value.harnesses.length > 0
    && value.harnesses.every(host => host === 'pi' || host === 'omp')
    && isStringArray(value.suites) && isBrickResources(value)
}

function isBrickResources(value: Record<string, unknown>): value is Resources<string, NativeConfig> {
  return pathResources.every(key => isStringArray(value[key]))
    && nativeMaps.every(key => isObject(value[key]) && Object.values(value[key]).every(isObject))
}

function isErrors(value: unknown): value is SuiteList['errors'] {
  return Array.isArray(value) && value.every(error => isObject(error) && typeof error.id === 'string' && typeof error.message === 'string')
}

function isBrickErrors(value: unknown): value is BrickList['errors'] {
  return isErrors(value) && value.every(error => 'suites' in error && isStringArray(error.suites))
}

export async function readDefinitionIssues(): Promise<DefinitionIssues> {
  const { suites, bricks } = await request('GET', '/api/suite-definitions/issues')
  if (!isErrors(suites) || !isBrickErrors(bricks)) throw new Error('Suite 和 Brick 错误清单格式无效。')
  return { suites, bricks }
}

export async function readBricks(): Promise<BrickList> {
  const response = await apiFetch('/api/bricks')
  if (!response.ok) throw new Error('无法读取 Brick 清单。')
  const result: unknown = await response.json()
  if (!isObject(result) || !Array.isArray(result.bricks) || !result.bricks.every(isBrick) || !isBrickErrors(result.errors)) {
    throw new Error('Brick 清单格式无效。')
  }
  return { bricks: result.bricks, errors: result.errors }
}

function isSuiteType(value: unknown): value is SuiteType {
  return value === 'system' || value === 'common' || value === 'feature'
}

function isDefinition(value: Record<string, unknown>, type: SuiteType, withId = false): value is Record<string, unknown> & SuiteDefinition {
  const { name, harness, skills, extensions, prompts, codemode } = value
  if (typeof name !== 'string' || !name.trim() || !isStringArray(skills) || !isStringArray(extensions)) return false
  if (value.bricks !== undefined && !isStringArray(value.bricks)) return false
  if (harness !== 'omp' && harness !== 'pi') return false
  if (harness === 'pi' && (!isStringArray(prompts) || (type === 'feature' ? codemode !== 'on' && codemode !== 'only' : 'codemode' in value))) return false
  return Object.keys(value).every(key => key === 'name' || key === 'harness' || key === 'skills' || key === 'extensions' || key === 'bricks'
    || (type === 'feature' && (key === 'icon' || key === 'description') && typeof value[key] === 'string')
    || (withId && (key === 'id' || key === 'suiteType')) || (harness === 'pi' && (key === 'prompts' || key === 'codemode')))
}

export function isSuite(value: unknown): value is Suite {
  return isObject(value) && typeof value.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(value.id)
    && isSuiteType(value.suiteType) && isDefinition(value, value.suiteType, true)
}

// Disk definitions can omit empty arrays. Invalid documents stay editable as raw text.
export function parseDefinition(text: string, type: SuiteType): SuiteDefinition | null {
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!isObject(value)) return null
  const definition = { skills: [], extensions: [], ...(value.harness === 'pi' && { prompts: [] }), ...value }
  return isDefinition(definition, type) ? definition : null
}

function isCondition(value: unknown) {
  return value === undefined || (typeof value === 'string' && !!value.trim())
}

export class SuiteRequestError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

type RemovalTask = { id: string; name: string; path: string; index: number }
export type SuiteRemovalPreview = { revision: string; removed: RemovalTask[]; retained: RemovalTask[]; unreadable: string[] }

function isRemovalList(value: unknown): value is RemovalTask[] {
  return Array.isArray(value) && value.every(row => isObject(row)
    && typeof row.id === 'string' && row.id.trim() && typeof row.name === 'string' && row.name.trim()
    && typeof row.path === 'string' && row.path && typeof row.index === 'number' && Number.isSafeInteger(row.index) && row.index >= 0)
}

export async function readSuiteRemoval(id: string): Promise<SuiteRemovalPreview> {
  const { revision, removed, retained, unreadable } = await request('GET', `/api/suites/${encodeURIComponent(id)}/removal`)
  if (typeof revision !== 'string' || !revision.trim() || !isRemovalList(removed) || !isRemovalList(retained)
    || !isStringArray(unreadable) || unreadable.some(path => !path)) throw new Error('Suite 删除预览无效。')
  return { revision, removed, retained, unreadable }
}

async function request(method: string, path: string, changes?: SuiteChanges | { revision: string } | Record<string, never>) {
  const response = await apiFetch(path, {
    method,
    ...(changes && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) }),
  })
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    if (!isObject(result) || typeof result.message !== 'string') throw new Error('定义请求失败。')
    if (typeof result.code !== 'string') throw new Error(result.message)
    throw new SuiteRequestError(result.code, result.message)
  }
  if (!isObject(result)) throw new Error('定义响应无效，无法确认操作结果。')
  return result
}

export async function suiteRequest(...args: [] | ['GET'] | ['DELETE', string, { revision: string }] | ['POST', undefined, SuiteChanges] | ['PUT', string, SuiteChanges]): Promise<SuiteList> {
  const [method = 'GET', id, changes] = args
  return parseSuiteList(await request(method, id === undefined ? '/api/suites' : `/api/suites/${encodeURIComponent(id)}`, changes))
}

export async function reloadDefinitions(): Promise<SuiteList> {
  return parseSuiteList(await request('POST', '/api/suite-definitions/reload', {}))
}

function parseSuiteList(result: Record<string, unknown>): SuiteList {
  const { suites, errors, nativeNames } = result
  if (!Array.isArray(suites) || !suites.every(isSuite)
    || !isErrors(errors)
    || (nativeNames !== undefined && !isNativeNames(nativeNames))
    || Object.keys(result).some(key => !['suites', 'errors', 'nativeNames'].includes(key))) {
    throw new Error('Suite 响应无效，无法确认操作结果。')
  }
  return { suites, errors, nativeNames }
}

function isNativeNames(value: unknown): value is NativeNames {
  return isObject(value) && Object.values(value).every(names => isObject(names) && Object.entries(names).every(
    ([kind, items]) => (kind === 'mcp' || kind === 'lsp' || kind === 'dap') && isStringArray(items)))
}

const fileNames: readonly string[] = ['suite.json', ...nativeFiles]
function isPackageFiles(value: unknown): value is SuitePackage['files'] {
  return isObject(value) && 'suite.json' in value && Object.entries(value).every(([name, file]) =>
    fileNames.includes(name) && isObject(file) && typeof file.text === 'string' &&
    typeof file.hash === 'string' && file.hash.length > 0 && Object.keys(file).length === 2)
}

function isComposition(value: unknown): value is Composition {
  function hasOrigin(item: unknown): item is Record<string, unknown> {
    return isObject(item) && typeof item.suiteId === 'string' && !!item.suiteId.trim() && isCondition(item.condition)
      && (item.brickId === undefined || (typeof item.brickId === 'string' && !!item.brickId.trim()))
  }
  return isObject(value) && pathResources.every(key => Array.isArray(value[key])
    && value[key].every(item => hasOrigin(item) && typeof item.path === 'string'))
    && nativeMaps.every(key => isObject(value[key])
      && Object.values(value[key]).every(item => hasOrigin(item) && isObject(item.config)))
}

export async function readSuite(id: string): Promise<SuitePackage> {
  const { id: returnedId, suiteType, files, composition, effectiveComposition, brickError } = await request('GET', `/api/suites/${encodeURIComponent(id)}`)
  if (returnedId !== id || !isSuiteType(suiteType) || !isPackageFiles(files)) throw new Error('Suite 文件响应无效，请重新读取。')
  if ((composition !== undefined && !isComposition(composition))
    || (effectiveComposition !== undefined && !isComposition(effectiveComposition))
    || (brickError !== undefined && (typeof brickError !== 'string' || !brickError.trim()))) {
    throw new Error('Suite 组合结果无效，请重新读取。')
  }
  return { id, suiteType, files, composition, effectiveComposition, brickError }
}

export type BrickSetup = Partial<Record<'setup.toml' | 'setup.md', string>>

export async function readBrickSetup(id: string): Promise<BrickSetup> {
  const { files } = await request('GET', `/api/bricks/${encodeURIComponent(id)}/setup`)
  if (!isObject(files) || Object.entries(files).some(([name, text]) =>
    (name !== 'setup.toml' && name !== 'setup.md') || typeof text !== 'string')) {
    throw new Error('Brick 配置说明响应无效。')
  }
  return files
}

type ResolutionIssue = {
  resource: keyof Resources<string, NativeConfig>
  message: string
  index?: number
  deferred?: boolean
}
export type ResolvedBrick = Resources<string, NativeConfig> & { issues: ResolutionIssue[] }

function isResolutionIssue(issue: unknown): issue is ResolutionIssue {
  if (!isObject(issue) || typeof issue.message !== 'string') return false
  if (nativeMaps.some(key => issue.resource === key)) return true
  return pathResources.some(key => issue.resource === key) && Number.isInteger(issue.index)
    && (issue.deferred === undefined || typeof issue.deferred === 'boolean')
}

function isResolvedBrick(value: Record<string, unknown>): value is ResolvedBrick {
  return Array.isArray(value.issues) && value.issues.every(isResolutionIssue) && isBrickResources(value)
}

export async function readResolvedBrick(id: string): Promise<ResolvedBrick> {
  const result = await request('GET', `/api/bricks/${encodeURIComponent(id)}/resolved`)
  if (!isResolvedBrick(result)) throw new Error('Brick 解析响应无效。')
  return result
}

export async function checkBrick(id: string): Promise<{ warnings: string[] }> {
  const { warnings } = await request('POST', `/api/bricks/${encodeURIComponent(id)}/check`)
  if (!isStringArray(warnings)) throw new Error('Brick 资源入口检查响应无效。')
  return { warnings }
}
