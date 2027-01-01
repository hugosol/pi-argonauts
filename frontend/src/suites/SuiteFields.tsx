import { lazy, Suspense, useState } from 'react'
import { MobileSheet } from '../app/MobileSheet'
import { useIsMobile } from '../app/viewport'
import { SuiteDialog } from './SuiteDialog'
import { professionIndex, professions, SuiteUnit } from './SuiteUnit'
import { NierButton } from '../app/NierButton'
import { harnessLabels, type SuiteFile } from '../controllers/suiteController'
import { updateFile, visibleNativeFiles, type Editor } from './suiteDraft'

const JsonEditor = lazy(() => import('./SuiteDocuments').then(module => ({ default: module.JsonEditor })))
export type EditProps = { editor: Editor; onChange: (editor: Editor) => void }

export function SuiteProfile({ editor, onChange }: EditProps) {
  const mobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const fields = editor.fields!
  const selected = professionIndex(fields.icon)
  const Picker = mobile ? MobileSheet : SuiteDialog
  return <div className="suite-profile">
    <button type="button" className="suite-unit-trigger" aria-haspopup="dialog" aria-expanded={open}
      aria-label={`选择 Suite 图标，当前${professions[selected][1]}`} onClick={() => setOpen(true)}>
      <SuiteUnit host={fields.harness} icon={fields.icon} />
      <span>{professions[selected][1]} ▾</span>
    </button>
    <label>Suite 描述<textarea className="suite-input" rows={2} placeholder="这份 Suite 适合什么工作？（可选）"
      value={fields.description ?? ''} onChange={event => onChange({ ...editor, fields: { ...fields, description: event.target.value || undefined } })} /></label>
    {open && <Picker title="选择 Suite 图标" onClose={() => setOpen(false)}>
      <div className="suite-unit-grid">
        {professions.map(([id, name], index) => <button type="button" key={id} className="suite-unit-choice"
          aria-pressed={selected === index} onClick={() => {
            onChange({ ...editor, fields: { ...fields, icon: id } })
            setOpen(false)
          }}>
          <SuiteUnit host={fields.harness} icon={id} />{name}
        </button>)}
      </div>
    </Picker>}
  </div>
}

export function SuiteIdentity({ editor, onChange }: EditProps) {
  const fields = editor.fields!
  return <div className="suite-identity">
    <label>Suite ID<input className="suite-input" value={editor.id} required pattern="[a-zA-Z0-9_\-]+"
      aria-describedby="suite-id-note" onChange={event => onChange({ ...editor, id: event.target.value })} /></label>
    <label>Suite 名称<input className="suite-input" value={fields.name} required pattern=".*\S.*"
      onChange={event => onChange({ ...editor, fields: { ...fields, name: event.target.value } })} /></label>
    <div><label htmlFor="suite-harness">适用宿主</label>
    <select id="suite-harness" className="suite-input" value={fields.harness} onChange={event => {
      const harness = event.target.value
      if (harness === 'omp' || harness === 'pi') onChange({ ...editor, fields: { ...fields, harness } })
    }}><option value="omp">OMP</option><option value="pi">Pi</option></select></div>
    <SuiteProfile editor={editor} onChange={onChange} />
    <p id="suite-id-note">ID 只能包含英文字母、数字、连字符和下划线。保存后 ID 和宿主不可更改，名称可以修改、重复。</p>
  </div>
}

export function FileEditor({ editor, onChange, name }: EditProps & { name: SuiteFile }) {
  const original = editor.source?.files[name]
  const value = editor.edits[name] ?? original?.text ?? ''
  const optional = name !== 'suite.json'
  const common = editor.source?.suiteType === 'common'
  const deleting = original && optional && editor.edits[name] !== undefined && !value.trim()
  return <div className="suite-file">
    {(name === 'lsp.json' || name === 'dap.json') && <p>LSP、DAP 仅适用于 OMP，配置不表示服务已安装或可用。</p>}
    {optional && <p>路径形式的 command{name !== 'dap.json' && ' 和 cwd'} 使用相对路径时，基于部署根目录。裸命令通过 PATH 查找。</p>}
    {optional && <div className="suite-file-actions">
      {common ? <span>留空不保留此项配置。</span> : deleting ? <strong>保存时删除</strong> : <span>{original ? '清空后保存会删除此文件。' : '可选，留空不创建文件。'}</span>}
      {original && <NierButton variant={deleting ? 'secondary' : 'danger'}
        onClick={() => onChange(updateFile(editor, name, deleting ? original.text : ''))}>
        {deleting ? '恢复' : common ? '清空' : '删除'} {name}</NierButton>}
    </div>}
    <Suspense fallback={<p role="status">正在加载编辑器…</p>}>
      <JsonEditor name={name} value={value} onChange={text => onChange(updateFile(editor, name, text))} />
    </Suspense>
  </div>
}

export function RepairFields(props: EditProps) {
  return <section aria-label="原文修复" className="suite-repair">
    <p>请修复原文。目录名就是 ID，不要在 suite.json 中填写 ID。Pi 还需设置 codemode 为 on 或 only。</p>
    <FileEditor {...props} name="suite.json" />
    {visibleNativeFiles(props.editor).map(name => <FileEditor key={name} {...props} name={name} />)}
  </section>
}

const pathLabels = { skills: 'skill 路径', extensions: 'extension 路径', prompts: 'Prompt templates' }
export function ResourceEditor({ editor, onChange, kind }: EditProps & { kind: keyof typeof pathLabels }) {
  const fields = editor.fields!
  return <>
    <p id="suite-path-note">每行一个路径。相对路径基于部署根目录（主配置 pi-argonauts.toml 所在目录），也可使用本机配置变量。
      {kind === 'skills' && <>可填目录或 SKILL.md；Pi 递归查找，OMP 只检查当前目录和直接子目录。留空不添加自有技能来源。
        仅技能来源可用 <code>{'${cwd}'}</code> 表示本次发起或恢复的工作目录，入口不存在时跳过。</>}
      {kind === 'extensions' && <>{harnessLabels[fields.harness]} extension 填写源入口文件{fields.harness === 'omp' && '或原生 extension 目录'}。</>}
    </p>
    <label>{pathLabels[kind]}<textarea className="suite-input" rows={9} spellCheck={false} aria-describedby="suite-path-note"
      value={fields[kind]} onChange={event => onChange({ ...editor, fields: { ...fields, [kind]: event.target.value } })} /></label>
  </>
}
