import type { Suite, SuiteList } from '../controllers/suiteController'
import { byHost, capabilities, shortPath, type Capability } from './SuiteCapabilities'
import { SuiteUnit } from './SuiteUnit'

type Slot = { kind: Capability; match?: string }
type CatalogEntry = { suite: Suite; slots: Slot[] }

export function catalogEntries(data: SuiteList, query: string, fixed: boolean) {
  const needle = query.trim().toLowerCase()
  const matches = (text: string) => text.toLowerCase().includes(needle)
  const entries: CatalogEntry[] = []
  for (const suite of data.suites) {
    if (!fixed && suite.suiteType !== 'feature') continue
    const slots: Slot[] = []
    for (const kind of byHost[suite.harness]) {
      const values = kind === 'skills' || kind === 'extensions' ? suite[kind]
        : kind === 'prompts' ? (suite.harness === 'pi' ? suite.prompts : undefined)
          : data.nativeNames?.[suite.id]?.[kind]
      if (values?.length) slots.push({ kind, match: needle ? values.find(matches) : undefined })
    }
    if (!needle || matches(suite.name) || matches(suite.id) || matches(suite.description ?? '')
      || suite.bricks?.some(matches) || slots.some(slot => slot.match)) entries.push({ suite, slots })
  }
  return entries.sort((a, b) => a.suite.name.localeCompare(b.suite.name, 'zh-CN') || a.suite.id.localeCompare(b.suite.id))
}

type Props = CatalogEntry & { busy: boolean; pending: boolean; onSelect: (suite: Suite, kind?: Capability) => void }

export function SuitePlate({ suite, slots, busy, pending, onSelect }: Props) {
  const label = `${suite.name} · ${suite.id}`
  const description = suite.description?.trim() || undefined
  const only = suite.harness === 'pi' && suite.codemode === 'only'
  const hit = slots.find(slot => slot.match)
  return <article className="suite-plate" data-host={suite.harness} aria-busy={pending}>
    <button type="button" className="suite-plate-main" aria-label={label} aria-description={description} title={label}
      disabled={busy} onClick={() => onSelect(suite)}>
      <SuiteUnit host={suite.harness} type={suite.suiteType} icon={suite.icon} />
      <strong>{suite.name}</strong>
      <code>{suite.id}</code>
      <span className="suite-enter" aria-hidden="true" />
      {description && <span className="suite-purpose">{description}</span>}
    </button>
    {hit?.match && <div className="suite-hit">{capabilities[hit.kind][0]} · {shortPath(hit.match)}</div>}
    {(slots.length > 0 || only) && <div className="suite-slots">
      {slots.map(({ kind, match }) => {
        const [title, , icon] = capabilities[kind]
        return <button key={kind} type="button" data-kind={kind} data-match={!!match} disabled={busy}
          aria-label={`${label} · ${title}`} title={title} onClick={() => onSelect(suite, kind)}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={icon} /></svg>
        </button>
      })}
      {only && <small>ONLY</small>}
    </div>}
  </article>
}
