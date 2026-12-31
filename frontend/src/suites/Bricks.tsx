import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { inspectTransition } from './catalogTransition'
import { brickKinds, Equipment } from './Equipment'
import { harnessLabels, readBricks, type Brick, type BrickList, type SuiteList } from '../controllers/suiteController'
import { brickCheckLabels, requestEnvironment, type BrickCheck } from '../controllers/environmentController'
import { useBrickLinks } from './BrickLinks'
import { BrickDetail, BrickStatus } from './BrickDetail'
import { capabilities, type Capability } from './SuiteCapabilities'
import { SuiteDialog } from './SuiteDialog'
import { MobileCatalogHeader } from './SuiteNavigation'
import { MobileHeader } from '../app/MobileHeader'
import { NierButton } from '../app/NierButton'
import type { EditProps } from './SuiteFields'
import './bricks.css'
import './brickHandheld.css'
import './brickMotion.css'

type Checks = Map<string, BrickCheck> | string

function useBricks(refresh: SuiteList | null, active = true) {
  const [list, setList] = useState<BrickList | null>(null)
  const [failed, setFailed] = useState(false)
  const [checks, setChecks] = useState<Checks>('正在读取…')
  useEffect(() => {
    if (!active) {
      setList(null)
      return
    }
    const abort = new AbortController()
    const { signal } = abort
    let timer: number | undefined
    function readChecks() {
      void requestEnvironment({ signal }).then(result => {
        if (signal.aborted) return
        if (result === 'forbidden') setChecks('仅服务所在机器可查看')
        else if (result.running) {
          setChecks('检测中…')
          timer = window.setTimeout(readChecks, 750)
        } else setChecks(new Map(result.bricks.map(item => [item.id, item])))
      }, () => { if (!signal.aborted) setChecks('无法读取检测状态') })
    }
    setList(null)
    setFailed(false)
    setChecks('正在读取…')
    readChecks()
    readBricks().then(result => { if (!signal.aborted) setList(result) }, () => { if (!signal.aborted) setFailed(true) })
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [refresh, active])
  return { list, failed, checks }
}

function checkFor(checks: Checks, id: string) {
  return typeof checks === 'string' ? checks : checks.get(id)
}

function CheckStatus({ checks, id }: { checks: Checks; id: string }) {
  return <BrickStatus result={checkFor(checks, id)} />
}

function matches(brick: Brick, needle: string) {
  if (!needle) return true
  const contains = (value: string) => value.toLowerCase().includes(needle)
  return contains(brick.name) || contains(brick.id) || contains(brick.description ?? '') || brick.sources.some(source => contains(source.url))
    || brick.skills.some(contains) || brick.extensions.some(contains) || brick.prompts.some(contains)
    || Object.keys(brick.mcpServers).some(contains) || Object.keys(brick.lspServers).some(contains)
    || Object.keys(brick.dapAdapters).some(contains) || brick.suites.some(contains)
}

const brickTypes = { builtin: 'Builtin', feature: 'Feature' }

const plaqueEdge = <svg viewBox="0 0 40 44" preserveAspectRatio="none" fill="none" stroke="currentColor">
  <path d="M10 .5L.5 10V34L10 43.5" />
  <path d="M4.5 13L13 4.5H40M4.5 31L13 39.5H40" opacity=".65" />
  <path d="M9 22l4-5 4 5-4 5Z" fill="currentColor" stroke="none" />
</svg>
const plaqueFrame = <span aria-hidden="true" className="brick-frame">{plaqueEdge}{plaqueEdge}</span>

function ReferenceAction({ label, path, disabled, onClick }: { label: string; path: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="brick-action" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={path} /></svg>
  </button>
}

type ReferenceProps = EditProps & {
  suites: SuiteList; editing: boolean; fixed: boolean; mobile: boolean; category: Capability | null
}

export function BrickReferences({ editor, editing, onChange, suites, fixed, mobile, category }: ReferenceProps) {
  const links = useBrickLinks()
  const { list, failed, checks } = useBricks(suites, editing || fixed || !!editor.fields!.bricks.length)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Brick>()
  const fields = editor.fields!
  const { harness, bricks } = fields
  const byId = useMemo(() => new Map(list?.bricks.map(brick => [brick.id, brick])), [list])
  const needle = query.trim().toLowerCase()
  const candidates = editing ? list?.bricks.filter(brick => brick.harnesses.includes(harness) && matches(brick, needle)) : undefined

  function replace(ids: string[]) {
    onChange({ ...editor, fields: { ...fields, bricks: ids } })
  }

  function move(index: number, offset: number) {
    const ids = bricks.slice()
    ids[index] = bricks[index + offset]
    ids[index + offset] = bricks[index]
    replace(ids)
  }

  function references(suiteId: string, ids: string[], editable: boolean) {
    if (category) {
      ids = ids.filter((id, index) => ids.lastIndexOf(id) === index && links.contributes(suiteId, id, category))
      if (!ids.length) return null
    } else if (!ids.length) return <span>未引用 Brick</span>
    return <ol className="brick-order" role="list">{ids.map((id, index) => {
      const brick = byId.get(id)
      const problem = list && !brick ? list.errors.find(error => error.id === id)?.message ?? '不存在'
        : brick && !brick.harnesses.includes(harness) ? `不适用于 ${harnessLabels[harness]}` : undefined
      const check = typeof checks !== 'string' && checks.get(id)
      const warning = check && check.state !== 'passed' && check.state !== 'unchecked'
        ? [brickCheckLabels[check.state], ...check.issues].join('：') : undefined
      const last = ids.lastIndexOf(id) === index
      const duplicate = !last || (suiteId !== editor.id && bricks.includes(id))
      return <li key={index}>
        {brick ? <button type="button" className="brick-reference" aria-haspopup="dialog" aria-label={`查看 Brick ${id} 详情`}
          aria-description={warning ?? problem} title={warning ?? (!editing && duplicate ? '已由后续引用接替' : undefined)}
          {...!problem && links.reference(suiteId, id, last)} onClick={() => { links.reset(); setSelected(brick) }}>
          {plaqueFrame}<span className="brick-mini" aria-hidden="true"><Equipment brick={brick} mobile={mobile} /></span>
          <span className="brick-reference-name">{brick.name !== id && <strong>{brick.name}</strong>}<code>{id}</code></span>
          {warning && <strong className="brick-problem" aria-hidden="true">!</strong>}
        </button> : <code>{id}</code>}
        {problem && <span className="brick-problem">{problem}</span>}
        {editable && <span className="brick-actions">
          <ReferenceAction label={`上移 Brick ${id}`} path="M3 8l5-5 5 5M8 3v11" disabled={!index} onClick={() => move(index, -1)} />
          <ReferenceAction label={`下移 Brick ${id}`} path="M3 8l5 5 5-5M8 13V2" disabled={index === ids.length - 1} onClick={() => move(index, 1)} />
          <ReferenceAction label={`移除 Brick ${id}`} path="M3 3l10 10M13 3L3 13" onClick={() => replace(bricks.filter((_, i) => i !== index))} />
        </span>}
      </li>
    })}</ol>
  }

  const own = references(editor.id, bricks, editing)
  const layers = fixed && (['system', 'common'] as const).map(type => {
    const suite = suites.suites.find(item => item.suiteType === type && item.harness === harness)
    if (!suite) return null
    const items = references(suite.id, suite.bricks ?? [], false)
    if (!items) return null
    const warning = suites.errors.find(error => error.id === suite.id)
    return <div className="brick-layer" key={suite.id}>
      <h4>{type === 'system' ? 'System' : 'Common'}</h4>
      {items}
      {warning && <span className="brick-problem">{warning.message}</span>}
    </div>
  })
  const hasFixed = layers && layers.some(Boolean)
  if (!own && !hasFixed) return null
  return <section className="suite-bricks" aria-label={category ? '相关 Bricks' : 'Brick 引用'}>
    <h3 className="brick-rule"><span>{category ? '相关 Bricks' : 'Bricks'}</span></h3>
    {own}
    {hasFixed && <section aria-label="固定 Brick 引用" className="brick-fixed">
      <h3 className="brick-rule"><span>固定 Bricks</span></h3>
      {layers}
    </section>}
    {editing && <p className="brick-guidance">引用变更保存后更新资源。同一个 Brick 仅在最后一次引用处展开。MCP、LSP 和 DAP 同名时采用最后一项声明，Suite 自有声明优先。</p>}
    {selected && <SuiteDialog title="Brick 详情" onClose={() => setSelected(undefined)}>
      <BrickDetail brick={selected} result={checkFor(checks, selected.id)} />
    </SuiteDialog>}
    {failed ? <p role="alert" className="suites-alert">无法读取 Brick 清单。请重新打开 Suite。</p> : !editing ? null : !candidates ?
      <span role="status">正在读取 Brick…</span> : <div className="brick-picker">
        <input type="search" aria-label="搜索可添加的 Brick" placeholder="搜索可添加的 Brick…" className="suite-input" value={query}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} onChange={event => setQuery(event.target.value)} />
        <div>{candidates.length ? candidates.map(brick => <button type="button" key={brick.id} aria-label={`添加 Brick ${brick.id}`}
          title={brick.description} onClick={() => { replace([...bricks, brick.id]); setQuery('') }}>
          <span aria-hidden="true">＋</span><span className="brick-mini" aria-hidden="true"><Equipment brick={brick} mobile={mobile} /></span> {brick.name}{brick.name !== brick.id && <code>{brick.id}</code>} <small>{brickTypes[brick.brickType]}</small>
        </button>) : <span>{needle ? '没有匹配的 Brick。' : '没有可添加的 Brick。'}</span>}</div>
      </div>}
  </section>
}

const types = ['feature', 'builtin'] as const
const hosts = ['shared', 'omp', 'pi'] as const
type Host = typeof hosts[number]
const hostNames = { shared: '通用', ...harnessLabels }

const seal = <svg className="brick-seal" viewBox="-90 -56 180 112" fill="none" stroke="currentColor">
  <path d="M-43-16-84 0-43 16M43-16 84 0 43 16" />
  <circle r="44" />
  <circle r="46" pathLength="60" strokeWidth="4" strokeDasharray=".2 .8" />
  <path d="M0-52V-40M0 40V52M-52 0H-40M40 0H52" />
  <g className="brick-etch">
    <circle r="50" strokeDasharray="30 9.27" />
    <path d="M-66 0-60-4-54 0-60 4ZM66 0 60-4 54 0 60 4Z" fill="currentColor" />
  </g>
</svg>

function hostOf(brick: Brick): Host {
  return brick.harnesses.length > 1 ? 'shared' : brick.harnesses[0]
}

type BrickGroup = { type: Brick['brickType']; rows: Record<Host, Brick[]>; count: number }

function groupBricks(list: BrickList, needle: string) {
  const groups: BrickGroup[] = types.map(type => ({ type, rows: { shared: [], omp: [], pi: [] }, count: 0 }))
  for (const brick of list.bricks) {
    if (!matches(brick, needle)) continue
    const group = groups.find(item => item.type === brick.brickType)!
    group.rows[hostOf(brick)].push(brick)
    group.count++
  }
  for (const { rows } of groups) {
    for (const host of hosts) rows[host].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
  }
  return groups.filter(group => group.count)
}

function BrickCard({ brick, checks, mobile, onOpen }: {
  brick: Brick; checks: Checks; mobile: boolean; onOpen: (brick: Brick, card: HTMLButtonElement) => void
}) {
  const label = `${brick.name} · ${brick.id}`
  const kinds = brickKinds(brick)
  const id = brick.id !== brick.name && <code>{brick.id}</code>
  const status = <span id={`brick-state-${brick.id}`}><CheckStatus checks={checks} id={brick.id} /></span>
  const description = brick.description && <span className="brick-description" id={`brick-summary-${brick.id}`}>{brick.description}</span>
  const stamp = <span className="brick-stamp" aria-hidden="true">
    {!mobile && seal}
    <span className="brick-insignia"><Equipment brick={brick} mobile={mobile} kinds={kinds} /></span>
  </span>
  return <button type="button" className="brick-card" data-brick-id={brick.id}
    aria-label={label} title={label} onClick={event => onOpen(brick, event.currentTarget)}
    aria-describedby={`brick-state-${brick.id} brick-capabilities-${brick.id}${brick.description ? ` brick-summary-${brick.id}` : ''}`}>
    {mobile ? <>
      {stamp}
      <span className="brick-caption"><strong>{brick.name}</strong>{status}</span>
      {id}
      {description}
    </> : <>
      <span className="brick-title"><strong>{brick.name}</strong>{id}</span>
      {stamp}
      <span className="brick-effect">{description}{status}</span>
    </>}
    <span id={`brick-capabilities-${brick.id}`} className="brick-capabilities">
      {kinds.map(kind => {
        const [name, , icon] = capabilities[kind]
        return <span key={kind} data-kind={kind}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
          {kind === 'prompts' ? 'Prompts' : name}
        </span>
      })}
      <small>引用 {brick.suites.length}</small>
    </span>
  </button>
}

function BrickNavigation({ groups, checks, search, id, scope, mobile, reload, onScope, onSelect, onBack }: {
  groups: BrickGroup[]; checks: Checks; search: ReactNode
  mobile: boolean; reload: ReactNode
  scope: Host | 'all'; onScope: (scope: Host | 'all') => void
  id: string; onSelect: (id: string) => void; onBack: () => void
}) {
  const sidebar = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const visible = useMemo(() => groups.map(({ type, rows }) => ({
    type, bricks: scope === 'all' ? hosts.flatMap(host => rows[host]) : rows[scope],
  })).filter(group => group.bricks.length), [groups, scope])
  let selected: Brick | undefined
  for (const { bricks } of visible) {
    selected = bricks.find(brick => brick.id === id)
    if (selected) break
  }
  selected ??= visible[0]?.bricks[0]

  useLayoutEffect(() => {
    detail.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    if (selected) onSelect(selected.id)
  }, [selected, onSelect])
  useLayoutEffect(() => {
    const list = sidebar.current
    const row = active.current
    if (!list || !row || !list.clientHeight) return
    // Only scroll the switcher, not the page containing the detail.
    const top = row.offsetTop - list.scrollTop
    if (top < 0 || top + row.offsetHeight > list.clientHeight) {
      list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2
    }
  }, [selected, mobile, visible])

  const switcher = (close?: () => void) => <section className="suite-switcher brick-switcher" aria-label="Brick 切换">
    {search}
    <div className="suites-filters" role="group" aria-label="按宿主筛选">
      {(['all', ...hosts] as const).map(host => <button type="button" key={host} aria-pressed={scope === host} onClick={() => onScope(host)}>
        {host === 'all' ? '全部' : hostNames[host]}
      </button>)}
    </div>
    <div className="suite-switch-list" ref={sidebar}>
      {!selected && mobile && <p>没有匹配的 Brick。</p>}
      {visible.map(({ type, bricks }) => <section key={type}>
        <h3>{brickTypes[type]} <small>{bricks.length}</small></h3>
        {bricks.map(brick => <button key={brick.id} type="button" className="work-option suite-row"
          aria-label={brick.name + ' · ' + brick.id} title={brick.id} aria-pressed={brick === selected}
          ref={brick === selected ? active : undefined} onClick={() => {
            if (brick !== selected) inspectTransition(mobile, () => onSelect(brick.id))
            close?.()
          }}>
          <span>{brick.name}{brick.id !== brick.name && <code>{brick.id}</code>}</span>
          <small>{hostNames[hostOf(brick)]}</small>
        </button>)}
      </section>)}
    </div>
  </section>

  return <div className="brick-workspace">
    {mobile ? <MobileCatalogHeader kind="Brick" title={selected?.name ?? 'Brick'} onBack={onBack} reload={reload}>
      {switcher}
    </MobileCatalogHeader> : <aside className="suite-rail">
      <div className="work-actions">
        <NierButton className="suite-back" variant="quiet" aria-label="返回 Brick 清单" onClick={onBack}>
          <span aria-hidden="true">‹</span>全部 Brick
        </NierButton>
      </div>
      {switcher()}
    </aside>}
    <div className="suite-workspace" tabIndex={-1} ref={detail}>
      {selected ? <BrickDetail key={selected.id} brick={selected} result={checkFor(checks, selected.id)} mobile={mobile} /> :
        <p role="status">没有匹配的 Brick。</p>}
    </div>
  </div>
}

export function BrickCatalog({ suites, active, mobile, reload }: {
  suites: SuiteList | null; active: boolean; mobile: boolean; reload: ReactNode
}) {
  const { list, failed, checks } = useBricks(suites, active)
  const [query, setQuery] = useState('')
  const [id, setId] = useState<string>()
  const [scope, setScope] = useState<Host | 'all'>('all')
  const origin = useRef({ id: '', scroll: 0, query: '' })
  const catalog = useRef<HTMLDivElement>(null)
  const needle = query.trim().toLowerCase()
  const groups = useMemo(() => list ? groupBricks(list, needle) : [], [list, needle])
  useLayoutEffect(() => {
    const from = origin.current
    if (id || !from.id || !catalog.current) return
    const card = from.query === query && catalog.current.querySelector<HTMLButtonElement>(`[data-brick-id="${from.id}"]`)
    const target = card || catalog.current.querySelector('input')
    target?.focus({ preventScroll: true })
    window.scrollTo(0, card ? from.scroll : 0)
    from.id = ''
  }, [id, query])

  if (!active) return null
  const header = mobile && <MobileHeader title="Brick" more={reload} />
  if (failed) return <>{header}<p role="alert" className="suites-alert">无法读取 Brick 清单。请重新打开清单。</p></>
  if (!list) return <>{header}<p role="status">正在读取 Brick…</p></>
  const search = <input className="suite-input" type="search" aria-label="搜索 Brick" placeholder={id ? '搜索 Brick…' : '搜索名称、ID、描述、来源或资源…'}
    value={query} onChange={event => setQuery(event.target.value)} />

  function open(brick: Brick, card: HTMLButtonElement) {
    origin.current = { id: brick.id, scroll: window.scrollY, query }
    // Only the focused crest participates, even when several Bricks use the same preset.
    if (!mobile) card.focus({ preventScroll: true })
    inspectTransition(mobile, () => setId(brick.id))
  }

  function back() {
    inspectTransition(mobile, () => {
      setId(undefined)
      setScope('all')
    })
  }

  if (id) return <BrickNavigation groups={groups} checks={checks} search={search} id={id} scope={scope} mobile={mobile} reload={reload}
    onScope={setScope} onSelect={setId} onBack={back} />
  const count = groups.reduce((sum, group) => sum + group.count, 0)
  const errors = list.errors.filter(error => !needle || [error.id, error.message, ...error.suites].some(text => text.toLowerCase().includes(needle)))
  return <div ref={catalog}>
    {header}
    <div className="suite-search brick-search">
      {search}
      <span role="status">{needle ? '匹配 ' + count + ' / ' + list.bricks.length : '共 ' + count + ' 项'}</span>
    </div>
    {!!errors.length && <section aria-label="定义错误" className="brick-errors">
      <h3>定义错误 · {errors.length}</h3>
      {errors.map(error => <div key={error.id}>
        <code>{error.id}</code><span>{error.message}</span>
        <span>{error.suites.length ? '引用 Suite：' + error.suites.join('、') : '暂无 Suite 引用。'}</span>
      </div>)}
    </section>}
    {!count && !errors.length && <p>{needle ? '没有匹配的 Brick。' : '尚未定义 Brick。'}</p>}
    {groups.map(({ type, rows, count }) => <section className="brick-group" data-stock={type} key={type} aria-label={brickTypes[type]}>
      <h3>{brickTypes[type]} <small>{count}</small>
        <span aria-hidden="true" className="brick-scenery">{mobile && <span className="brick-keeper" />}</span>
      </h3>
      {hosts.map(host => rows[host].length > 0 && <section key={host}>
        <h4>{hostNames[host]} <small>{rows[host].length}</small></h4>
        <div className="suite-plates">
          {rows[host].map(brick => <div className="brick-slot" key={brick.id}>
            <BrickCard brick={brick} checks={checks} mobile={mobile} onOpen={open} />
          </div>)}
        </div>
      </section>)}
    </section>)}
  </div>
}
