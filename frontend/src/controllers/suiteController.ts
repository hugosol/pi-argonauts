export type SuiteDefinition = {
  name: string
  bricks?: string[]
  skills: string[]
  extensions: string[]
} & (
  { harness: 'omp' } |
  { harness: 'pi'; prompts: string[]; codemode: 'on' | 'only' }
)
export type Suite = SuiteDefinition & { id: string }
export const harnessLabels = { omp: 'OMP', pi: 'Pi' } as const

export function suiteOption(suite: Suite) {
  return `${suite.name} · ${harnessLabels[suite.harness]} · ${suite.id}`
}

export type Brick = {
  id: string
  name: string
  description?: string
  source?: string
  harnesses: Suite['harness'][]
  skills: string[]
  mcpServers: Record<string, Record<string, unknown>>
  suites: string[]
}
export type BrickList = { bricks: Brick[]; errors: SuiteList['errors'] }

export type SuiteFixedExtension = {
  id: string
  label: string
  harness: 'omp' | 'pi'
  kind: 'fixed'
  entrypoint: string
  roles: ('standalone' | 'manager' | 'node' | 'chief' | 'chief-delegated')[]
}
type NativeNames = Record<string, Partial<Record<'mcp' | 'lsp' | 'dap', string[]>>>
export type SuiteList = {
  suites: Suite[]
  nativeNames?: NativeNames
  errors: { id: string; message: string }[]
  fixedExtensions: SuiteFixedExtension[]
}
export const nativeFiles = ['mcp.json', 'lsp.json', 'dap.json'] as const
export type SuiteFile = 'suite.json' | typeof nativeFiles[number]
type Package<Hash> = { id: string; files: Partial<Record<SuiteFile, { text: string; hash: Hash }>> }
type Composition = {
  skills: { path: string; brickId?: string }[]
  mcpServers: Record<string, { config: Record<string, unknown>; brickId?: string }>
}
export type SuitePackage = Package<string> & {
  files: { 'suite.json': { text: string; hash: string } }
  composition?: Composition
  brickError?: string
}
export type SuiteChanges = Package<string | null>

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string')

function isBrick(value: unknown): value is Brick {
  return isObject(value) && typeof value.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(value.id)
    && typeof value.name === 'string' && !!value.name.trim()
    && (value.description === undefined || typeof value.description === 'string')
    && (value.source === undefined || typeof value.source === 'string')
    && Array.isArray(value.harnesses) && value.harnesses.length > 0
    && value.harnesses.every(host => host === 'pi' || host === 'omp')
    && isStringArray(value.skills) && isStringArray(value.suites)
    && isObject(value.mcpServers) && Object.values(value.mcpServers).every(isObject)
}

function isErrors(value: unknown): value is SuiteList['errors'] {
  return Array.isArray(value) && value.every(error => isObject(error) && typeof error.id === 'string' && typeof error.message === 'string')
}

export async function readBricks(): Promise<BrickList> {
  const response = await fetch('/api/bricks')
  if (!response.ok) throw new Error('无法读取 Brick 清单。')
  const result: unknown = await response.json()
  if (!isObject(result) || !Array.isArray(result.bricks) || !result.bricks.every(isBrick) || !isErrors(result.errors)) {
    throw new Error('Brick 清单格式无效。')
  }
  return { bricks: result.bricks, errors: result.errors }
}

function isDefinition(value: Record<string, unknown>, withId = false): value is Record<string, unknown> & SuiteDefinition {
  const { name, harness, skills, extensions, prompts, codemode } = value
  if (typeof name !== 'string' || !name.trim() || !isStringArray(skills) || !isStringArray(extensions)) return false
  if (value.bricks !== undefined && !isStringArray(value.bricks)) return false
  if (harness !== 'omp' && harness !== 'pi') return false
  if (harness === 'pi' && (!isStringArray(prompts) || (codemode !== 'on' && codemode !== 'only'))) return false
  return Object.keys(value).every(key => key === 'name' || key === 'harness' || key === 'skills' || key === 'extensions' || key === 'bricks'
    || (withId && key === 'id') || (harness === 'pi' && (key === 'prompts' || key === 'codemode')))
}

export function isSuite(value: unknown): value is Suite {
  return isObject(value) && typeof value.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(value.id) && isDefinition(value, true)
}

// Disk definitions can omit empty arrays. Invalid documents stay editable as raw text.
export function parseDefinition(text: string): SuiteDefinition | null {
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!isObject(value)) return null
  const definition = { skills: [], extensions: [], ...(value.harness === 'pi' && { prompts: [] }), ...value }
  return isDefinition(definition) ? definition : null
}

function isFixedExtension(value: unknown): value is SuiteFixedExtension {
  return isObject(value) && typeof value.id === 'string' && typeof value.label === 'string'
    && (value.harness === 'omp' || value.harness === 'pi')
    && value.kind === 'fixed' && typeof value.entrypoint === 'string'
    && Array.isArray(value.roles) && value.roles.every(role => role === 'standalone' || role === 'manager' || role === 'node' || role === 'chief' || role === 'chief-delegated')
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
  const { revision, removed, retained, unreadable } = await request('GET', `/${encodeURIComponent(id)}/removal`)
  if (typeof revision !== 'string' || !revision.trim() || !isRemovalList(removed) || !isRemovalList(retained)
    || !isStringArray(unreadable) || unreadable.some(path => !path)) throw new Error('Suite 删除预览无效。')
  return { revision, removed, retained, unreadable }
}

async function request(method: string, path: string, changes?: SuiteChanges | { revision: string }) {
  const response = await fetch(`/api/suites${path}`, {
    method,
    ...(changes && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) }),
  })
  const result: unknown = await response.json()
  if (!response.ok) {
    if (!isObject(result) || typeof result.message !== 'string') throw new Error('Suite 请求失败。')
    if (typeof result.code !== 'string') throw new Error(result.message)
    throw new SuiteRequestError(result.code, result.message)
  }
  if (!isObject(result)) throw new Error('Suite 响应无效，无法确认操作结果。')
  return result
}

export async function suiteRequest(...args: [] | ['GET'] | ['DELETE', string, { revision: string }] | ['POST', undefined, SuiteChanges] | ['PUT', string, SuiteChanges]): Promise<SuiteList> {
  const [method = 'GET', id, changes] = args
  const result = await request(method, id === undefined ? '' : `/${encodeURIComponent(id)}`, changes)
  const { suites, errors, fixedExtensions, nativeNames } = result
  if (!Array.isArray(suites) || !suites.every(isSuite)
    || !isErrors(errors)
    || !Array.isArray(fixedExtensions) || !fixedExtensions.every(isFixedExtension)
    || (nativeNames !== undefined && !isNativeNames(nativeNames))
    || Object.keys(result).some(key => !['suites', 'errors', 'fixedExtensions', 'nativeNames'].includes(key))) {
    throw new Error('Suite 响应无效，无法确认操作结果。')
  }
  return { suites, errors, fixedExtensions, nativeNames }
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
    return isObject(item) && (item.brickId === undefined || (typeof item.brickId === 'string' && !!item.brickId.trim()))
  }
  return isObject(value) && Array.isArray(value.skills)
    && value.skills.every(skill => hasOrigin(skill) && typeof skill.path === 'string')
    && isObject(value.mcpServers) && Object.values(value.mcpServers).every(server => hasOrigin(server) && isObject(server.config))
}

export async function readSuite(id: string): Promise<SuitePackage> {
  const { id: returnedId, files, composition, brickError } = await request('GET', `/${encodeURIComponent(id)}`)
  if (returnedId !== id || !isPackageFiles(files)) throw new Error('Suite 文件响应无效，请重新读取。')
  if (composition !== undefined && !isComposition(composition)) throw new Error('Suite 组合结果无效，请重新读取。')
  if (brickError !== undefined && (typeof brickError !== 'string' || !brickError.trim() || composition !== undefined)) {
    throw new Error('Suite 组合结果无效，请重新读取。')
  }
  return { id, files, composition, brickError }
}

export type SuiteSetup = Partial<Record<'setup.toml' | 'setup.md', string>>

export async function readSuiteSetup(id: string): Promise<SuiteSetup> {
  const { files } = await request('GET', `/${encodeURIComponent(id)}/setup`)
  if (!isObject(files) || Object.entries(files).some(([name, text]) =>
    (name !== 'setup.toml' && name !== 'setup.md') || typeof text !== 'string')) {
    throw new Error('Suite 配置说明响应无效。')
  }
  return files
}

export async function checkSuite(id: string): Promise<{ warnings: string[] }> {
  const { warnings } = await request('POST', `/${encodeURIComponent(id)}/check`)
  if (!isStringArray(warnings)) throw new Error('Suite 检查响应无效。')
  return { warnings }
}
