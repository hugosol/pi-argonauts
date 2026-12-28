import { useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NierButton } from '../app/NierButton'
import { nativeResources, type Composition, type ResourceOrigin, type Suite } from '../controllers/suiteController'
import { SuiteCorners, SuiteCrest } from './SuiteCrest'
import { FileEditor, ResourceEditor, type EditProps } from './SuiteFields'
import type { Editor } from './suiteDraft'
import { useBrickLinks } from './BrickLinks'
import { SuiteOrbit } from './SuiteOrbit'
import './SuiteCapabilities.css'

export type Capability = 'skills' | 'extensions' | 'mcp' | 'lsp' | 'dap' | 'prompts'
export const capabilities: Record<Capability, readonly [title: string, unit: string, iconPath: string]> = {
  skills: ['Skills', '个来源', 'M3 7l9-5 9 5-9 5z M3 12l9 5 9-5 M3 17l9 5 9-5'],
  extensions: ['Extensions', '个入口', 'M3 3h7a2.5 2.5 0 1 1 5 0h5v6a2.5 2.5 0 1 0 0 5v7h-6a2.5 2.5 0 1 0-5 0H3v-7a2.5 2.5 0 1 0 0-5z'],
  mcp: ['MCP', '个服务', 'M9 9h6v6H9z M2 2h5v5H2z M17 2h5v5h-5z M10 19h4v4h-4z M7 7l2 2m6 0 2-2m-5 8v4'],
  lsp: ['LSP', '个服务', 'M7 6l-6 6 6 6m10-12 6 6-6 6M14 3l-4 18'],
  dap: ['DAP', '个调试器', 'M6 8h12v7a6 6 0 0 1-12 0z M9 8V5a3 3 0 0 1 6 0v3M2 5l4 4m12 0 4-4M2 13h4m12 0h4M2 21l4-4m12 0 4 4m-10-5v6'],
  prompts: ['Prompt Templates', '个路径', 'M5 2h10l4 4v16H5z M14 2v5h5M8 11h8m-8 4h8m-8 4h5'],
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

// In the 1000 × 600 chart, the orbit occupies (250, 60) through (750, 460).
// The elbow is also the inner end of the caption rule, independent of sample length.
const positions = {
  skills:     { x: 324, y: 184, elbow: 246, rule: 90, left: 8, right: 246 },
  extensions: { x: 609, y: 108, elbow: 727, rule: 43, left: 727, right: 992 },
  mcp:        { x: 375, y: 406, elbow: 246, rule: 348, left: 8, right: 246 },
  lsp:        { x: 715, y: 239, elbow: 780, rule: 256, left: 780, right: 992 },
  dap:        { x: 623, y: 381, elbow: 689, rule: 448, left: 689, right: 950 },
  prompts:    { x: 691, y: 315, elbow: 743, rule: 360, left: 743, right: 992 },
} satisfies Record<Capability, { x: number; y: number; elbow: number; rule: number; left: number; right: number }>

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
  const { harness, codemode } = editor.fields!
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
      locate(kind, 'nearest')
    }
    if (document.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.startViewTransition(update)
    } else update()
  }

  function locate(kind: Capability, block: ScrollLogicalPosition = 'center') {
    const button = board.current?.querySelector<HTMLButtonElement>(`[data-kind="${kind}"] .suite-toggle`)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block })
  }

  const arrow = <svg className="suite-arrow" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 16 16 4M5 4h11v11" /></svg>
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
      <div className="suite-diagram">
        <SuiteOrbit host={harness} codemodeOnly={codemode === 'only'} />
        {slots.map(({ kind, title, position: { x, y }, state, summary }) =>
          <button key={kind} type="button" className="suite-jump" {...links.category(kind)} data-kind={kind} data-state={state}
            style={{ left: `${(x - 250) / 5}%`, top: `${(y - 60) / 4}%` }}
            aria-label={`定位 ${title}`} aria-describedby={`suite-${kind}-count`} onClick={() => locate(kind)}>
            <SuiteCrest kind={kind} />{summary.changed && <span className="suite-change" />}
          </button>)}
      </div>
      {slots.map(({ kind, title, position: { x, y, left, right, elbow, rule }, summary, state }) =>
        <section key={kind} data-kind={kind} data-state={state} className="suite-slot" aria-label={title}
          style={{ gridTemplateRows: `${rule / 6}% auto 1fr`, gridTemplateColumns: `${left / 10}% ${(right - left) / 10}% 1fr` }}>
          <button type="button" className="suite-toggle" {...links.category(kind)} aria-label={title} aria-expanded="false"
            aria-describedby={`suite-${kind}-count`} onClick={() => toggle(kind)}>
            <svg className="suite-leader" viewBox="0 0 1000 600" preserveAspectRatio="none" aria-hidden="true">
              <path d={`M${x} ${y}L${elbow} ${rule}H${left === elbow ? right : left}`} />
              <circle cx={elbow} cy={rule} r="3" />
            </svg>
            <span className="suite-pin" style={{ left: `${x / 10}%`, top: `${y / 6}%` }}>
              <SuiteCrest kind={kind} />{summary.changed && <span className="suite-change" />}
            </span>
            <span className="suite-caption">
              <span className="suite-category">{title}</span>
              <span className="suite-count" id={`suite-${kind}-count`}>
                {links.count(kind) ? `贡献 ${links.count(kind)} / ${summary.items.length}` : summary.count}
              </span>{arrow}
            </span>
            <Sample kind={kind} items={summary.items} changed={summary.changed} />
          </button>
        </section>)}
    </div>
  </div>
}
