import {
  nativeFiles, parseDefinition, type Suite, type SuiteChanges, type SuiteDefinition, type SuiteFile, type SuitePackage,
} from '../controllers/suiteController'

type Fields = {
  name: string
  icon?: string
  description?: string
  harness: Suite['harness']
  bricks: string[]
  skills: string
  extensions: string
  prompts: string
  codemode: 'on' | 'only' | undefined
}
export type Editor = {
  id: string
  source: SuitePackage | null
  original: Fields | null
  fields: Fields | null
  edits: Partial<Record<SuiteFile, string>>
}

function fieldsOf(suite: SuiteDefinition): Fields {
  return {
    name: suite.name, icon: suite.icon, description: suite.description, harness: suite.harness, bricks: suite.bricks ?? [],
    skills: suite.skills.join('\n'), extensions: suite.extensions.join('\n'),
    prompts: suite.harness === 'pi' ? suite.prompts.join('\n') : '',
    codemode: suite.harness === 'pi' ? suite.codemode : undefined,
  }
}

export function createEditor(harness: Suite['harness']): Editor {
  return { id: '', source: null, original: null, edits: {},
    fields: { harness, name: '', bricks: [], skills: '', extensions: '', prompts: '', codemode: 'on' } }
}

export function editPackage(source: SuitePackage, repair: boolean): Editor {
  const definition = parseDefinition(source.files['suite.json'].text, source.suiteType)
  const original = definition && fieldsOf(definition)
  return { id: source.id, source, original, fields: repair ? null : original, edits: {} }
}

export function visibleNativeFiles(editor: Editor) {
  const harness = (editor.fields ?? editor.original)?.harness
  return harness === 'pi' ? nativeFiles.filter(name => name === 'mcp.json' || editor.source?.files[name]) : nativeFiles
}

export function updateFile(editor: Editor, name: SuiteFile, text: string): Editor {
  const edits = { ...editor.edits }
  // Browsers expose textarea line endings as LF. A reverted edit must not rewrite CRLF files.
  const original = editor.source?.files[name]?.text
  if (text === (original ?? '') || (original?.includes('\r') && text === original.replace(/\r\n?/g, '\n'))) delete edits[name]
  else edits[name] = text
  return { ...editor, edits }
}

function fieldsChanged({ fields, original }: Editor) {
  return fields !== null && fields !== original && (!original || fields.name !== original.name ||
    fields.icon !== original.icon || fields.description !== original.description ||
    fields.bricks.length !== original.bricks.length || fields.bricks.some((id, index) => id !== original.bricks[index]) ||
    fields.skills !== original.skills || fields.extensions !== original.extensions ||
    fields.prompts !== original.prompts || fields.codemode !== original.codemode)
}

export function hasChanges(editor: Editor) {
  if (!editor.source) return !!(editor.id || editor.fields?.name || editor.fields?.icon || editor.fields?.description)
  return fieldsChanged(editor) || Object.keys(editor.edits).length > 0
}

function serialize(fields: Fields, original: Fields | null) {
  const { name, harness, codemode } = fields
  if (!name.trim()) throw new Error('请填写非空的 Suite 名称。')
  function paths(key: 'skills' | 'extensions' | 'prompts') {
    const text = fields[key]
    if (!text) return []
    if (text === original?.[key]) return text.split('\n')
    return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  }
  const definition = {
    name, icon: fields.icon, description: fields.description, harness,
    ...(fields.bricks.length && { bricks: fields.bricks }), skills: paths('skills'), extensions: paths('extensions'),
    ...(harness === 'pi' && { prompts: paths('prompts'), codemode }),
  }
  return JSON.stringify(definition, null, 2) + '\n'
}

export function packageChanges(editor: Editor): SuiteChanges {
  const { id, source, fields, edits } = editor
  const files: SuiteChanges['files'] = {}
  const common = source?.suiteType === 'common'
  const definition = fields && fieldsChanged(editor) ? serialize(fields, editor.original) : edits['suite.json']
  if (common) {
    files['suite.json'] = { text: definition ?? source.files['suite.json'].text, hash: null }
  } else if (definition !== undefined && definition !== source?.files['suite.json'].text) {
    if (!fields) {
      const parsed = parseDefinition(definition, 'feature')
      if (!parsed) throw new Error('suite.json 格式无效，请检查名称、宿主和路径列表。')
      if (editor.original && parsed.harness !== editor.original.harness) throw new Error('保存后不可更改 Suite 宿主。')
    }
    files['suite.json'] = { text: definition, hash: source?.files['suite.json']?.hash ?? null }
  }
  for (const name of visibleNativeFiles(editor)) {
    const raw = edits[name] ?? (common ? source.files[name]?.text : undefined)
    if (raw === undefined) continue
    const text = raw.trim() ? raw : ''
    const hash = common ? null : source?.files[name]?.hash ?? null
    if (text) {
      try { JSON.parse(text) } catch { throw new Error(`${name} 的 JSON 格式无效，请修正后保存。`) }
    }
    if (text || hash !== null) files[name] = { text, hash }
  }
  return { id, files }
}
