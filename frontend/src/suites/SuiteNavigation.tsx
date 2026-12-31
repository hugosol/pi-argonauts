import { useMemo, useState, type ReactNode } from 'react'
import { AppIcon } from '../app/AppIcon'
import { MobileHeader } from '../app/MobileHeader'
import { MobileSheet } from '../app/MobileSheet'
import { NierButton } from '../app/NierButton'
import { NierTitleText } from '../app/NierTitleText'
import { harnessLabels, type Suite, type SuiteList } from '../controllers/suiteController'
import type { Capability } from './SuiteCapabilities'
import { catalogEntries, SuitePlate } from './SuitePlate'
import { HostFlag, SuiteUnit } from './SuiteUnit'
import './suiteNavigation.css'

type Host = Suite['harness']
const hosts = ['omp', 'pi'] as const

export function MobileCatalogHeader({ kind, title, reload, onBack, busy, children }: {
  kind: 'Suite' | 'Brick'
  title: string
  reload: ReactNode
  onBack: () => void
  busy?: boolean
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const label = `切换 ${kind}`
  return <>
    <MobileHeader title={title} more={reload}
      back={{ label: kind === 'Suite' ? '返回 Suite 列表' : '返回 Brick 清单', onClick: onBack, disabled: busy }}
      switcher={{ label, expanded: open, onClick: () => setOpen(true), disabled: busy }} />
    {open && <MobileSheet title={label} onClose={() => setOpen(false)} storageKey={`pi-argonauts.${kind.toLowerCase()}.switcher.expanded`}
      className="suite-switch-sheet" initialFocus=".suite-row[aria-pressed='true']">
      {children(() => setOpen(false))}
    </MobileSheet>}
  </>
}

type NavigationProps = {
  data: SuiteList
  reload: ReactNode
  notice: ReactNode
  current?: string
  pending?: string
  workspaceTitle?: string
  active: boolean
  mobile: boolean
  busy: boolean
  onCreate: (host: Host) => void
  onSelect: (suite: Suite, kind?: Capability) => void
  onRepair: (id: string) => void
  onBack: () => void
}

export function SuiteNavigation({ data, notice, current, pending, workspaceTitle, active, mobile, busy, onCreate, onSelect, onRepair, onBack, reload }: NavigationProps) {
  const [scope, setScope] = useState<Host | 'all'>('all')
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState({ omp: false, pi: false })
  const [fixed, setFixed] = useState(false)
  const [errorsOpen, setErrorsOpen] = useState(false)
  const groups = useMemo(() => {
    const entries = catalogEntries(data, query, fixed)
    return hosts.filter(host => scope === 'all' || host === scope).map(host => {
      const rows = entries.filter(({ suite }) => suite.harness === host)
      const names = new Set<string>()
      const duplicates = new Set<string>()
      for (const { suite } of rows) {
        if (names.has(suite.name)) duplicates.add(suite.name)
        names.add(suite.name)
      }
      return { host, rows, duplicates }
    }).filter(group => group.rows.length)
  }, [data, query, scope, fixed])
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0)
  const filter = [scope === 'all' ? '' : harnessLabels[scope], query.trim()].filter(Boolean).join(' · ')
  if (mobile && !active) return null
  if (workspaceTitle !== undefined) {
    const switcher = (close?: () => void) => <section className="suite-switcher" aria-label="Suite 切换">
      {filter && <div className="suite-active-filter">
        <span>筛选结果 · {count}</span><strong>{filter}</strong>
        <button type="button" aria-label="清除筛选" title="清除筛选" onClick={() => { setScope('all'); setQuery('') }}>×</button>
      </div>}
      <div className="suite-switch-list">
        {!count && <p>{filter ? '没有匹配的 Suite。' : '尚未定义 Suite'}</p>}
        {groups.map(({ host, rows, duplicates }) => <section key={host}>
          <h3><HostFlag host={host} />{harnessLabels[host]}</h3>
          {rows.map(({ suite }) => <button key={suite.id} type="button" className="work-option suite-row" disabled={busy}
            aria-label={`${suite.name} · ${suite.id}`} aria-pressed={(pending ?? current) === suite.id} aria-busy={pending === suite.id} title={suite.id}
            onClick={() => { close?.(); onSelect(suite) }}>
            <SuiteUnit host={host} type={suite.suiteType} icon={suite.icon} />
            <span>{suite.name}{duplicates.has(suite.name) && <code>{suite.id}</code>}</span>
          </button>)}
        </section>)}
      </div>
    </section>
    if (mobile) return <MobileCatalogHeader kind="Suite" title={workspaceTitle} onBack={onBack} busy={busy} reload={reload}>
      {switcher}
    </MobileCatalogHeader>
    return <aside className="suite-rail">
      <div className="work-actions">
        <NierButton className="suite-back" variant="quiet" onClick={onBack} disabled={busy} aria-label="返回 Suite 列表">
          <span aria-hidden="true">‹</span>全部 Suite</NierButton>
        {reload}
      </div>
      {switcher()}
    </aside>
  }

  const fixedToggle = <label className="suite-fixed-toggle"><input type="checkbox" checked={fixed} onChange={event => setFixed(event.target.checked)} />显示固定 Suite</label>
  const create = <NierButton variant={mobile ? 'quiet' : 'primary'} disabled={busy || !!pending} onClick={() => onCreate(scope === 'pi' ? 'pi' : 'omp')} aria-label="创建 Suite">
    {mobile ? '创建 Suite' : <><span aria-hidden="true">＋</span>创建</>}
  </NierButton>
  return <section className="suite-catalog" aria-label="Suite 列表">
    {mobile ? <MobileHeader title="Suite" more={<>{create}{reload}</>} /> : <header className="work-actions">
      <h1>
        <svg className="suite-standard" aria-hidden="true" focusable="false" width="66" height="60" viewBox="0 0 66 60" fill="currentColor">
          <path d="M7 0 11 6 7 10 3 6ZM6 9H8V58H6ZM3 10H11V12H3ZM3 43H11V45H3ZM4 56H10L12 60H2Z" />
          <g className="suite-standard-cloth">
            <path d="M10 10Q22 5 37 9T63 8V44Q52 49 37 45T10 46Z" />
            <path d="M13 12Q23 8 37 12T60 12V42Q51 46 37 42T13 42Z" fill="none" stroke="var(--nier-control)" />
            <g transform="translate(22 13) scale(1.4)" color="var(--nier-raised)"><AppIcon name="suite" selected /></g>
          </g>
        </svg>
        <NierTitleText>Suite</NierTitleText>
      </h1>
      {reload}{fixedToggle}{create}
    </header>}
    {notice}
    {data.errors.length > 0 && <details className="suites-errors" open={errorsOpen} onToggle={event => setErrorsOpen(event.currentTarget.open)}>
      <summary>配置错误 · {data.errors.length}</summary>
      {data.errors.map(error => <div key={error.id}>
        <p><strong>Suite · {error.id}</strong><br />{error.message}</p>
        {data.suites.find(suite => suite.id === error.id)?.suiteType !== 'system' &&
          <NierButton disabled={busy || !!pending} onClick={() => onRepair(error.id)}>修复 {error.id}</NierButton>}
      </div>)}
    </details>}
    <div className="suite-search">
      <input className="suite-input" type="search" aria-label="搜索 Suite" placeholder="搜索名称、ID、描述、路径或服务…"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="suites-filters" role="group" aria-label="按宿主筛选">
        {(['all', ...hosts] as const).map(host => <button type="button" key={host} aria-pressed={scope === host} onClick={() => setScope(host)}>
          {host === 'all' ? '全部' : harnessLabels[host]}
        </button>)}
      </div>
      {mobile && fixedToggle}
    </div>
    {!count && <p>{filter ? '没有匹配的 Suite。' : '尚未定义 Suite'}</p>}
    {groups.map(({ host, rows }) => <section className="suite-group" key={host} data-host={host}>
      <h2><button type="button" aria-expanded={!folded[host]} onClick={() => setFolded({ ...folded, [host]: !folded[host] })}>
        <HostFlag host={host} />{harnessLabels[host]} <small>{rows.length}</small>
        <span className="suite-group-rule" aria-hidden="true" />
        <span aria-hidden="true">{folded[host] ? '+' : '−'}</span>
      </button></h2>
      {!folded[host] && <div className="suite-plates">
        {rows.map(entry => <SuitePlate key={entry.suite.id} {...entry} busy={busy} pending={pending === entry.suite.id} onSelect={onSelect} />)}
      </div>}
    </section>)}
  </section>
}
