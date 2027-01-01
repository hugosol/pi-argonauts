import { apiFetch } from '../security/client'
import { createContext, useMemo, useSyncExternalStore } from 'react'
import { NierButton } from '../app/NierButton'
import type { ResendStatus, SessionTarget } from '../controllers/agentController'
import type { Annotations, QuestionActions } from './ReaderQuestion'
import type { SessionFeed } from './sessionFeed'
import { ViewerItem, type ViewerField } from './viewerItem'
import { createViewerList, type ViewerSection } from './viewerList'
import { isViewerSnapshot, type ViewerCommand, type ViewerEntry, type ViewerResult, type ViewerSnapshot } from './viewerState'
import { CommandIcon } from '../agents/AgentArt'

export function findSession<T extends { harness?: string; sessionId: string }>(sessions: T[], target: SessionTarget) {
  return sessions.find(item => item.harness === target.harness && item.sessionId === target.sessionId)
}

export type Viewer = {
  sessions: SessionTarget[]
  sections: ViewerSection[]
  selected: SessionTarget | null
  id: string | undefined
  contextUsage: ViewerEntry['contextUsage']
  draft: { text: string; annotations: Annotations; receipt?: ResendStatus | 'pending'; sent?: number }
  status: string | undefined
  add: (target: SessionTarget) => Promise<SessionTarget | undefined>
  select: (target: SessionTarget) => void
  remove: (target: SessionTarget, action: 'remove' | 'close') => Promise<string | undefined>
  edit: (text: string) => void
  quote: (text: string) => void
  annotate: QuestionActions['annotate']
  focus: (field: ViewerField | null) => void
  flush: () => void
  collect: () => Promise<boolean>
  send: () => void
}

const emptyDraft: Viewer['draft'] = { text: '', annotations: new Map() }

async function request(command: ViewerCommand, keepalive: boolean) {
  try {
    const response = await apiFetch('/api/sessions/viewer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
      cache: 'no-store', keepalive, signal: AbortSignal.timeout(30000),
    })
    if (!response.ok && response.status !== 409) return
    const snapshot: unknown = await response.json()
    if (isViewerSnapshot(snapshot)) return { snapshot, ok: response.ok }
    if (command.action === 'close' && snapshot && typeof snapshot === 'object' &&
        'closeError' in snapshot && typeof snapshot.closeError === 'string') {
      return { closeError: snapshot.closeError }
    }
  } catch {
    // Without a valid snapshot we don't know whether the server accepted the command.
    return undefined
  }
}

function createViewer(feed: SessionFeed) {
  let frame = feed.getSnapshot()
  let server: ViewerSnapshot | undefined
  let generation = 0
  let items: ViewerItem[] = []
  let sessions: SessionTarget[] = []
  let selected: ViewerItem | undefined
  let notify: (() => void) | undefined
  let view: Viewer
  const list = createViewerList()
  let sections: ViewerSection[] = []

  const client = { live: () => frame.connection === 'live', post, publish }
  const actions = {
    add, select, remove,
    edit(text: string) { selected?.change({ action: 'draft', id: selected.entry.id, text }) },
    quote(value: string) {
      if (!selected) return
      const text = selected.draft.text
      const separator = text && !text.endsWith('\n') ? '\n' : ''
      const citation = value.replace(/\r\n?/g, '\n').replace(/^/gm, '> ') + '\n\n'
      selected.change({ action: 'draft', id: selected.entry.id, text: text + separator + citation })
    },
    annotate(messageId, label, text, order) {
      selected?.change({ action: 'annotate', id: selected.entry.id, messageId, label, text: text.trim() ? text : '', order })
    },
    focus(field: ViewerField | null) { selected?.focus(field) },
    flush() { if (selected?.dirty) void selected.flush() },
    async collect() {
      const item = selected
      return !!item && await item.run('collect') && selected === item
    },
    send() { void selected?.run('send') },
  } satisfies Omit<Viewer, 'sessions' | 'sections' | 'selected' | 'id' | 'contextUsage' | 'draft' | 'status'>

  function publish() {
    view = { ...actions, sessions, sections, selected: selected?.target ?? null, id: selected?.entry.id,
      contextUsage: selected?.entry.contextUsage, draft: selected?.draft ?? emptyDraft, status: selected?.status }
    notify?.()
  }

  function apply(snapshot: ViewerSnapshot | undefined, registrationsChanged = false) {
    if (snapshot && server?.epoch === snapshot.epoch && server.revision >= snapshot.revision) {
      if (registrationsChanged) {
        const next = list(items, frame.sessions)
        if (next !== sections) {
          sections = next
          publish()
        }
      }
      return
    }
    if (!snapshot || (server && server.epoch !== snapshot.epoch)) generation++
    server = snapshot
    const entries = snapshot?.entries ?? []
    if (entries.length === items.length && entries.every((entry, i) => items[i].entry.id === entry.id)) {
      entries.forEach((entry, i) => items[i].update(entry))
    } else {
      const previous = new Map(items.map(item => [item.entry.id, item]))
      const next = entries.map(entry => {
        const item = previous.get(entry.id)
        if (!item) return new ViewerItem(entry, client)
        previous.delete(entry.id)
        item.update(entry)
        return item
      })
      for (const removed of previous.values()) removed.discard()
      if (selected && previous.has(selected.entry.id)) {
        const index = items.indexOf(selected)
        const retained = (item: ViewerItem) => !previous.has(item.entry.id)
        selected = items.slice(index + 1).find(retained) ?? items.slice(0, index).reverse().find(retained)
      }
      items = next
      sessions = items.map(item => item.target)
      selected ??= items[0]
      registrationsChanged = true
    }
    if (registrationsChanged) sections = list(items, frame.sessions)
    publish()
  }

  async function post(command: ViewerCommand, keepalive = false): Promise<ViewerResult> {
    const start = generation
    const response = await request(command, keepalive)
    if (start !== generation) return 'stale'
    if (!response) return 'failed'
    if (response.closeError !== undefined) return { closeError: response.closeError }
    if (server && response.snapshot.epoch !== server.epoch) return 'stale'
    apply(response.snapshot)
    return response.ok ? 'ok' : 'conflict'
  }

  function select(target: SessionTarget) {
    const item = items[sessions.indexOf(target)]
    if (!item || item === selected) return
    selected?.focus(null)
    actions.flush()
    selected = item
    publish()
  }

  async function add(target: SessionTarget) {
    const existing = findSession(sessions, target)
    if (existing) return existing
    const { harness, sessionId, displayName } = target
    await post({ action: 'open', harness, sessionId, displayName })
    return findSession(sessions, target)
  }

  async function remove(target: SessionTarget, action: 'remove' | 'close') {
    const item = items[sessions.indexOf(target)]
    if (!item) return
    const { id } = item.entry
    const result = await post(action === 'close' ? { action, id } : { action, id, confirmed: true })
    if (result === 'ok' || !items.includes(item)) return
    if (typeof result === 'object') return result.closeError
    if (result === 'conflict') return '会话状态已变化，请重新确认。'
    return action === 'close' ? '无法确认关闭结果，请检查连接和终端状态。' : '无法解除 view，请检查连接后重试。'
  }

  function sync() {
    const previous = frame
    frame = feed.getSnapshot()
    const reconnected = previous.connection !== frame.connection
    const registrationsChanged = previous.sessions !== frame.sessions
    if (!reconnected && previous.viewer === frame.viewer && (!registrationsChanged || !items.length)) return
    if (!client.live()) {
      for (const item of items) item.interrupt()
      publish()
      return
    }
    apply(frame.viewer, registrationsChanged)
    if (reconnected) for (const item of items) if (item.dirty) void item.flush('reconnect')
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    for (const item of items) {
      if (!item.dirty) continue
      event.preventDefault()
      event.returnValue = true
      void item.flush('leaving')
    }
  }

  apply(frame.viewer)
  return {
    getSnapshot: () => view,
    subscribe(onChange: () => void) {
      notify = onChange
      const unsubscribe = feed.subscribe(sync)
      sync()
      window.addEventListener('beforeunload', beforeUnload)
      return () => {
        notify = undefined
        unsubscribe()
        window.removeEventListener('beforeunload', beforeUnload)
        for (const item of items) if (item.dirty) void item.flush('leaving')
      }
    },
  }
}

export function useViewer(feed: SessionFeed): Viewer {
  const client = useMemo(() => createViewer(feed), [feed])
  return useSyncExternalStore(client.subscribe, client.getSnapshot)
}

export type ViewActions = {
  sessions: SessionTarget[]
  onView: (target: SessionTarget, mode?: 'foreground' | 'background') => void
}
export const LaunchView = createContext<ViewActions | null>(null)

export function ViewButton({ view, target }: { view: ViewActions; target: SessionTarget }) {
  const viewed = !!findSession(view.sessions, target)
  return <NierButton className="agent-view-button" aria-label="view" aria-pressed={viewed}
    title={viewed ? '已加入 viewer，点击查看' : '加入 viewer 并查看'} onClick={() => view.onView(target)}>
    <CommandIcon action="view" /><span>view</span>
  </NierButton>
}
