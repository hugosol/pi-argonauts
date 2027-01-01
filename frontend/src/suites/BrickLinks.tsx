import { createContext, useContext, useMemo, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react'
import { nativeResources, type Composition, type ResourceOrigin } from '../controllers/suiteController'
import type { Capability } from './SuiteCapabilities'

type Contribution = { suiteId: string; counts: Partial<Record<Capability, number>> }
type Target = { brick?: Contribution; kind?: Capability }

// Composition has already deduplicated Brick IDs. The winning Suite owns all remaining entries for that ID.
function contributions(composition: Composition) {
  const result = new Map<string, Contribution>()
  function add(kind: Capability, { suiteId, brickId }: ResourceOrigin) {
    if (!brickId) return
    let source = result.get(brickId)
    if (!source) {
      source = { suiteId, counts: {} }
      result.set(brickId, source)
    }
    source.counts[kind] = (source.counts[kind] ?? 0) + 1
  }
  for (const kind of ['skills', 'extensions', 'prompts'] as const) {
    for (const item of composition[kind]) add(kind, item)
  }
  for (const kind of ['mcp', 'lsp', 'dap'] as const) {
    for (const name in composition[nativeResources[kind]]) add(kind, composition[nativeResources[kind]][name])
  }
  return result
}

type LinkState = {
  sources?: Map<string, Contribution>
  active?: Target
  setTarget: (target?: Target) => void
}
const Links = createContext<LinkState | null>(null)

export function BrickLinks({ composition, children }: { composition?: Composition; children: ReactNode }) {
  const sources = useMemo(() => composition && contributions(composition), [composition])
  const [active, setTarget] = useState<Target>()
  if (active && !sources) setTarget(undefined)
  return <Links.Provider value={{ sources, active, setTarget }}>{children}</Links.Provider>
}

export function useBrickLinks() {
  const { sources, active, setTarget } = useContext(Links)!
  const reset = () => setTarget(undefined)

  function events(next: Target | undefined, parent?: Target) {
    if (!sources?.size) return
    return {
      onPointerEnter: (event: PointerEvent) => { if (event.pointerType !== 'touch') setTarget(next) },
      onPointerLeave: () => setTarget(parent),
      onFocus: (event: FocusEvent) => { if (event.target.matches(':focus-visible')) setTarget(next) },
      onBlur: reset,
    }
  }

  function reference(suiteId: string, id: string, last: boolean) {
    const source = sources?.get(id)
    if (!source || source.suiteId !== suiteId || !last) return { 'data-link': sources ? 'idle' : undefined }
    const linked = active?.brick ? active.brick === source : active?.kind && source.counts[active.kind]
    return { ...events({ brick: source }), 'data-link': linked ? 'linked' : undefined }
  }

  function category(kind: Capability) {
    const linked = active?.brick ? active.brick.counts[kind] : active?.kind === kind
    return { ...events({ kind }), 'data-link': active && (linked ? 'linked' : 'dim') }
  }

  function resource(item: ResourceOrigin, kind?: Capability) {
    const brick = item.brickId && sources?.get(item.brickId)
    const parent = kind && { kind }
    return {
      ...events(brick ? { brick, kind } : undefined, parent),
      'data-link': active?.brick && (active.brick === brick ? 'linked' : 'dim'),
    }
  }

  return {
    reference, category, resource, reset,
    contributes(suiteId: string, id: string, kind: Capability) {
      const source = sources?.get(id)
      return source?.suiteId === suiteId && !!source.counts[kind]
    },
    count: (kind: Capability) => active?.brick?.counts[kind],
    // Never move the row under the pointer. Other summaries may surface matches beyond the fifth row.
    prioritize: (kind: Capability) => active?.kind !== kind && active?.brick?.counts[kind]
      ? (item: ResourceOrigin | string) => typeof item !== 'string' && !!item.brickId && sources?.get(item.brickId) === active.brick
      : undefined,
  }
}
