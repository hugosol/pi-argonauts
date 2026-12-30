import { useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NierButton } from '../app/NierButton'
import { useIsMobile } from '../app/viewport'
import { nativeResources, type Composition, type ResourceOrigin, type Suite } from '../controllers/suiteController'
import { SuiteCorners, SuiteCrest } from './SuiteCrest'
import { FileEditor, ResourceEditor, type EditProps } from './SuiteFields'
import type { Editor } from './suiteDraft'
import { useBrickLinks } from './BrickLinks'
import { SuiteOrbit, SuiteSignal } from './SuiteOrbit'
import './SuiteCapabilities.css'

export type Capability = 'skills' | 'extensions' | 'mcp' | 'lsp' | 'dap' | 'prompts'
export const capabilities: Record<Capability, readonly [title: string, unit: string, iconPath: string]> = {
  skills: ['Skills', '个来源', 'M2 7Q7 6 12 10Q17 6 22 7V20Q17 19 12 23Q7 19 2 20ZM12 10V23M12 1 13 3 15 4 13 5 12 7 11 5 9 4 11 3Z'],
  extensions: ['Extensions', '个入口', 'M2 6 7 2Q12 8 17 2L22 6 23 11 18 12 17 16 19 20 12 23 5 20 7 16 6 12 1 11ZM5 7 7 16 12 18 17 16 19 7M12 8V14'],
  mcp: ['MCP', '个服务', 'M8 13 17 4 23 1 20 7 11 16ZM4 10 14 20M9 15 3 21M1 19 5 23'],
  lsp: ['LSP', '个服务', 'M1 12Q12 -3 23 12Q12 27 1 12ZM16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12ZM12 1V4M12 20V23'],
  dap: ['DAP', '个调试器', 'M21 10A9 9 0 1 1 3 10 9 9 0 1 1 21 10ZM9 19 5 23H19L15 19M12 5 13 9 17 10 13 11 12 15 11 11 7 10 11 9Z'],
  prompts: ['Prompt Templates', '个路径', 'M9 2H19Q22 2 22 7H18V18Q18 22 14 22H5Q2 22 2 17H6V6Q6 2 9 2ZM6 17H12Q12 22 15 22M18 7V5Q18 2 20 2M9 7H15M9 11H14'],
}
const nativeKeys = { mcp: 'mcpServers', lsp: 'servers', dap: 'adapters' } as const
type Native = keyof typeof nativeKeys
export const byHost: Record<Suite['harness'], Capability[]> = {
  omp: ['skills', 'extensions', 'mcp', 'lsp', 'dap'],
  pi: ['skills', 'extensions', 'mcp', 'prompts'],
}

function nativeConfig(kind: Native, raw: string): Record<string, unknown> | null {
  try {
    const values = JSON.parse(raw)?.[nativeKeys[kind]]
    if (values && typeof values === 'object' && !Array.isArray(values)) return values
  } catch { /* An unfinished draft is still editable. */ }
  return null
}

type SampleItem = string | (ResourceOrigin & { path: string })
type Summary = { items: SampleItem[]; count: string; changed: boolean; invalid?: boolean }

// In the 1000 × 600 chart the orbit is centered at (500, 282), with radii 174 and 219.
// The elbow is also the inner end of the caption rule, independent of sample length.
const positions = {
  skills:     { x: 356, y: 159, elbow: 304, rule: 108 },
  extensions: { x: 356, y: 405, elbow: 304, rule: 365 },
  mcp:        { x: 610, y: 112, elbow: 691, rule: 58 },
  lsp:        { x: 674, y: 282, elbow: 727, rule: 265 },
  dap:        { x: 610, y: 452, elbow: 691, rule: 461 },
  prompts:    { x: 638, y: 415, elbow: 700, rule: 365 },
}

function describe(kind: Capability, editor: Editor, composition?: Composition): Summary {
  const fields = editor.fields!
  const unit = capabilities[kind][1]
  if (!composition && editor.source?.brickError) return { items: [], count: '组合失败', changed: false, invalid: true }
  if (kind === 'mcp' || kind === 'lsp' || kind === 'dap') {
    const file = `${kind}.json` as const
    const changed = editor.edits[file] !== undefined
    if (composition) {
      const items = Object.entries(composition[nativeResources[kind]]).map(([path, { suiteId, brickId }]) => ({ path, suiteId, brickId }))
      return { items, count: items.length ? `${items.length} ${unit}` : '未配置', changed }
    }
    const text = editor.edits[file] ?? editor.source?.files[file]?.text
    if (!text?.trim()) return { items: [], count: changed && editor.source?.files[file] ? '待删除' : '未配置', changed }
    const config = nativeConfig(kind, text)
    if (!config) return { items: [file], count: '格式有误', changed, invalid: true }
    const items = Object.keys(config)
    return { items, count: `${items.length} ${unit}`, changed }
  }
  const items = composition?.[kind] ?? fields[kind].split('\n').map(line => line.trim()).filter(Boolean)
  return { items, count: items.length ? `${items.length} ${unit}` : '未配置', changed: fields[kind] !== (editor.original?.[kind] ?? '') }
}

export function shortPath(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean)
  const last = parts.at(-1) ?? path
  if (last === 'SKILL.md' && parts.length > 1) return `${parts.at(-2)}/${last}`
  return last.match(/^\$\{.*\.([^.}]+)\}$/)?.[1] ?? last
}

function Origin({ item, compact }: { item: ResourceOrigin; compact?: boolean }) {
  return <span className="suite-origin" data-brick={item.brickId} title={compact ? `${item.suiteId} · ${item.brickId ?? 'Suite 自有'}` : undefined}>
    {!compact && <>{item.suiteId} · </>}<span>{item.brickId ?? 'Suite 自有'}</span>
    {!compact && item.condition && <> · 适用：{item.condition}</>}
  </span>
}

function Sample({ kind, items, changed }: { kind: Capability; items: SampleItem[]; changed: boolean }) {
  const paths = kind === 'skills' || kind === 'extensions' || kind === 'prompts'
  const links = useBrickLinks()
  const matches = links.prioritize(kind)
  const visible = Math.min(items.length, 5)
  const remaining = items.length - visible
  // Stable partition of just the visible window, without sorting or changing the saved composition.
  const sample: SampleItem[] = []
  if (matches) {
    for (const item of items) {
      if (matches(item)) sample.push(item)
      if (sample.length === visible) break
    }
    for (let i = 0; sample.length < visible; i++) {
      if (!matches(items[i])) sample.push(items[i])
    }
  }
  const names = []
  for (let i = 0; i < visible; i++) {
    const item = matches ? sample[i] : items[i]
    const label = typeof item === 'string' ? item : item.path
    names.push(<code key={i} title={label} {...typeof item !== 'string' && links.resource(item, kind)}>{typeof item !== 'string' && <Origin item={item} compact />}{paths ? shortPath(label) : label}</code>)
  }
  return <>
    {visible > 0 && <span className="suite-sample">{names}</span>}
    {(changed || remaining > 0) && <span className="suite-more">
      {changed && <strong>未保存</strong>}{remaining > 0 && `还有 ${remaining} 项`}
    </span>}
  </>
}

function CopyText({ text }: { text: string }) {
  const [result, setResult] = useState('')
  return <NierButton variant="quiet" onClick={async () => {
    try {
      await navigator.clipboard.writeText(text)
      setResult('已复制')
    } catch { setResult('请手动复制') }
  }}>{result || '复制'}</NierButton>
}

function ComposedNative({ kind, editor, onChange, editing, composition }: EditProps & { kind: Native; editing: boolean; composition: Composition }) {
  const links = useBrickLinks()
  const [raw, setRaw] = useState(false)
  const filename = `${kind}.json` as const
  const file = editor.source!.files[filename]
  const entries = useMemo(() => Object.entries(composition[nativeResources[kind]]).map(([name, item]) =>
    ({ name, item, json: JSON.stringify(item.config, null, 2) })), [composition, kind])
  return <>
    {!editing && file && <div className="work-actions suite-source-actions">
      <code>Suite 自有 · {filename}</code>
      <NierButton onClick={() => setRaw(!raw)}>{raw ? '查看明细' : '查看原文'}</NierButton>
      <CopyText text={file.text} />
    </div>}
    {!editing && raw && file ? <pre>{file.text}</pre> : entries.map(({ name, item, json }) =>
      editing && !item.brickId && item.suiteId === editor.id ? null : <details key={name} className="suite-entry" open {...links.resource(item)}>
        <summary>{name}<Origin item={item} /></summary><pre>{json}</pre>
      </details>)}
    {!editing && !entries.length && !raw && <p>未声明 {capabilities[kind][0]} {kind === 'dap' ? '调试器' : '服务'}。</p>}
    {editing && <><h3>Suite 自有</h3><FileEditor name={filename} editor={editor} onChange={onChange} /></>}
  </>
}

function Detail({ kind, editor, onChange, editing, composition }: EditProps & { kind: Capability; editing: boolean; composition?: Composition }) {
  const fields = editor.fields!
  const links = useBrickLinks()
  const brickError = editor.source?.brickError
  if (!composition && brickError && !editing) return <p>无法组合资源。请编辑 Suite，修复 Brick 引用。</p>
  if (kind === 'mcp' || kind === 'lsp' || kind === 'dap') {
    const name = `${kind}.json` as const
    if (composition) return <ComposedNative key={String(editing)} composition={composition} kind={kind} editor={editor} onChange={onChange} editing={editing} />
    return <>{brickError && <h3>Suite 自有</h3>}<FileEditor name={name} editor={editor} onChange={onChange} /></>
  }
  const paths = composition?.[kind] ?? []
  return <>
    {kind === 'skills' && (!editing || composition) && <p>技能来源由宿主发现，不代表已加载的技能。{fields.harness === 'pi' ? 'Pi 递归查找。' : 'OMP 只检查指定目录和直接子目录。'}</p>}
    {paths.length ? <ul className="suite-paths">{paths.map((item, index) => {
      if (editing && !item.brickId && item.suiteId === editor.id) return null
      return <li key={index} {...links.resource(item)}><Origin item={item} /><code>{item.path}</code><CopyText text={item.path} /></li>
    })}</ul> : !editing && <p>未配置</p>}
    {editing && <>{(composition || brickError) && <h3>Suite 自有</h3>}<ResourceEditor kind={kind} editor={editor} onChange={onChange} /></>}
  </>
}

type Props = EditProps & {
  editing: boolean; expanded: Capability | null; onExpand: (kind: Capability | null) => void
  composition?: Composition; fixed: boolean
}

export function SuiteCapabilities({ editor, onChange, editing, expanded, onExpand, composition, fixed }: Props) {
  const links = useBrickLinks()
  const board = useRef<HTMLDivElement>(null)
  const mobile = useIsMobile()
  const { harness, codemode, icon } = editor.fields!
  const kinds = byHost[harness]
  const preview = editing && !fixed && !editor.original?.bricks.length ? undefined : composition
  const slots = useMemo(() => expanded ? [] : kinds.map(kind => {
    const summary = describe(kind, editor, preview)
    const state = summary.invalid ? 'invalid' : summary.items.length ? 'preview' : 'empty'
    return { kind, title: capabilities[kind][0], summary, state, position: positions[kind] }
  }), [expanded, kinds, editor, preview])

  function toggle(kind: Capability) {
    links.reset()
    const update = () => {
      if (!board.current) return
      flushSync(() => onExpand(expanded ? null : kind))
      const button = board.current.querySelector<HTMLButtonElement>(`[data-kind="${kind}"] .suite-toggle`)
      button?.focus({ preventScroll: true })
      button?.scrollIntoView({ block: 'nearest' })
    }
    if (document.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.startViewTransition(update)
    } else update()
  }

  const arrow = <svg className="suite-arrow" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <path d={mobile ? 'M7 4 13 10 7 16' : 'M4 16 16 4M5 4h11v11'} />
  </svg>
  if (expanded) return <div className="suite-board" ref={board}>
    <section className="suite-tile" data-kind={expanded} aria-label={capabilities[expanded][0]}>
      <SuiteCorners kind={expanded} />
      <button type="button" className="suite-toggle" {...links.category(expanded)} aria-label="收起" aria-expanded="true" onClick={() => toggle(expanded)}>
        <SuiteCrest kind={expanded} />
        <span className="suite-category">{capabilities[expanded][0]}</span>
        <span className="suite-contract">收起</span>{arrow}
      </button>
      <div className="suite-body"><Detail composition={composition} kind={expanded} editor={editor} editing={editing} onChange={onChange} /></div>
    </section>
  </div>

  return <div className="suite-board" ref={board}>
    <div className="suite-chart">
      {!mobile && <SuiteOrbit host={harness} type={editor.source?.suiteType} icon={icon} codemodeOnly={codemode === 'only'} />}
      {slots.map(({ kind, title, position: { x, y, elbow, rule }, summary, state }) => {
        const edge = x < 500 ? 0 : 1000
        const count = links.count(kind)
        return <section key={kind} data-kind={kind} data-state={state} className="suite-slot" aria-label={title}
          style={mobile ? undefined : { gridTemplateRows: `${rule / 6}% auto 1fr`, gridTemplateColumns: `${Math.min(edge, elbow) / 10}% ${Math.abs(edge - elbow) / 10}% 1fr` }}>
          <button type="button" className="suite-toggle" {...links.category(kind)} aria-label={title} aria-expanded="false"
            aria-describedby={`suite-${kind}-count`} onClick={() => toggle(kind)}>
            {!mobile && <>
              <svg className="suite-leader" viewBox="0 0 1000 600" preserveAspectRatio="none" aria-hidden="true">
                <path d={`M${x} ${y}L${elbow} ${rule}H${edge}`} />
                <path d={`M${elbow} ${rule - 5}l4 5-4 5-4-5Z`} fill="currentColor" />
              </svg>
              <SuiteSignal kind={kind} />
            </>}
            <span className="suite-pin" style={mobile ? undefined : { left: `${x / 10}%`, top: `${y / 6}%` }}>
              <SuiteCrest kind={kind} />{summary.changed && <span className="suite-change" />}
            </span>
            <span className="suite-caption">
              <span className="suite-category">{title}</span>
              <span className="suite-count" id={`suite-${kind}-count`}>
                {mobile && summary.changed && <strong>未保存 · </strong>}{count ? `贡献 ${count} / ${summary.items.length}` : summary.count}
              </span>{arrow}
            </span>
            {!mobile && <Sample kind={kind} items={summary.items} changed={summary.changed} />}
          </button>
        </section>
      })}
    </div>
  </div>
}
