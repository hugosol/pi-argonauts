import { createContext, useMemo, useSyncExternalStore } from 'react'
import { NierButton } from '../app/NierButton'
import type { ResendStatus, SessionTarget } from '../controllers/agentController'
import type { Annotations, QuestionActions } from './ReaderQuestion'
import type { SessionFeed } from './sessionFeed'
import { ViewerItem, type ViewerField } from './viewerItem'
import { isViewerSnapshot, type ViewerCommand, type ViewerSnapshot } from './viewerState'

export function findSession<T extends { harness?: string; sessionId: string }>(sessions: T[], target: SessionTarget) {
  return sessions.find(item => item.harness === target.harness && item.sessionId === target.sessionId)
}

export type Viewer = {
  sessions: SessionTarget[]
  selected: SessionTarget | null
  id: string | undefined
  draft: { text: string; annotations: Annotations; receipt?: ResendStatus | 'pending'; sent?: number }
  status: string | undefined
  open: (target: SessionTarget, mode?: 'foreground' | 'background') => void
  remove: (target: SessionTarget) => void
  edit: (text: string) => void
  quote: (text: string) => void
  annotate: QuestionActions['annotate']
  focus: (field: ViewerField | null) => void
  flush: () => void
  collect: () => Promise<boolean>
  send: () => void
}

const emptyDraft: Viewer['draft'] = { text: '', annotations: new Map() }
const confirmRemoval = '确认移除viewer？将清空该会话批注及回复草稿'

async function request(command: ViewerCommand, keepalive: boolean) {
  try {
    const response = await fetch('/api/sessions/viewer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
      cache: 'no-store', keepalive, signal: AbortSignal.timeout(30000),
    })
    if (!response.ok && response.status !== 409) return
    const snapshot: unknown = await response.json()
    if (isViewerSnapshot(snapshot)) return { snapshot, ok: response.ok }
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
  let selectionRequest = 0
  let opening = false
  let error: string | undefined
  let notify: (() => void) | undefined
  let view: Viewer

  const client = { live: () => frame.connection === 'live', post, publish }
  const actions = {
    open, remove,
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
  } satisfies Omit<Viewer, 'sessions' | 'selected' | 'id' | 'draft' | 'status'>

  function publish() {
    view = { ...actions, sessions, selected: opening ? null : selected?.target ?? null, id: selected?.entry.id,
      draft: selected?.draft ?? emptyDraft, status: opening ? '正在打开会话…' : error ?? selected?.status }
    notify?.()
  }

  function apply(snapshot: ViewerSnapshot | undefined) {
    if (snapshot && server?.epoch === snapshot.epoch && server.revision >= snapshot.revision) return
    if (!snapshot || (server && server.epoch !== snapshot.epoch)) {
      generation++
      error = undefined
    }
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
    }
    publish()
  }

  async function post(command: ViewerCommand, keepalive = false): Promise<'ok' | 'conflict' | 'failed' | 'stale'> {
    const start = generation
    const response = await request(command, keepalive)
    if (start !== generation) return 'stale'
    if (!response) return 'failed'
    if (server && response.snapshot.epoch !== server.epoch) return 'stale'
    apply(response.snapshot)
    return response.ok ? 'ok' : 'conflict'
  }

  function select(item: ViewerItem) {
    if (selected !== item) {
      selected?.focus(null)
      actions.flush()
      selected = item
    }
    publish()
  }

  async function open(target: SessionTarget, mode: 'foreground' | 'background' = 'foreground') {
    const foreground = mode === 'foreground'
    const ticket = foreground ? ++selectionRequest : selectionRequest
    error = undefined
    const existing = findSession(sessions, target)
    if (existing) {
      if (foreground) {
        opening = false
        select(items[sessions.indexOf(existing)])
      }
      return
    }
    if (foreground) {
      opening = true
      publish()
    }
    const { harness, sessionId, displayName } = target
    await post({ action: 'open', harness, sessionId, displayName })
    if (foreground && ticket !== selectionRequest) return
    if (foreground) opening = false
    const opened = findSession(sessions, target)
    if (opened) {
      if (foreground) select(items[sessions.indexOf(opened)])
    } else {
      error = `无法将 ${displayName} 加入 viewer，请检查连接后重试。`
      publish()
    }
  }

  async function remove(target: SessionTarget) {
    const item = items[sessions.indexOf(target)]
    if (!item) return
    const { id, text, annotations } = item.entry
    const confirmed = !!text || !!annotations.length || item.dirty
    if (confirmed && !window.confirm(confirmRemoval)) return
    error = undefined
    let result = await post({ action: 'remove', id, confirmed })
    if (!confirmed && result === 'conflict' && items.includes(item)) {
      if (!window.confirm(confirmRemoval)) return
      result = await post({ action: 'remove', id, confirmed: true })
    }
    if (result !== 'ok' && items.includes(item)) {
      error = `无法移出 ${target.displayName}，请检查连接后重试。`
      publish()
    }
  }

  function sync() {
    const previous = frame
    frame = feed.getSnapshot()
    const reconnected = previous.connection !== frame.connection
    if (!reconnected && previous.viewer === frame.viewer) return
    if (!client.live()) {
      for (const item of items) item.interrupt()
      publish()
      return
    }
    apply(frame.viewer)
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

export type ViewActions = { viewer: Viewer; onView: () => void }
export const LaunchView = createContext<ViewActions | null>(null)

export function ViewButton({ view, target }: { view: ViewActions; target: SessionTarget }) {
  const viewed = !!findSession(view.viewer.sessions, target)
  return <NierButton aria-pressed={viewed} variant={viewed ? 'primary' : 'secondary'} onClick={() => {
    view.viewer.open(target)
    view.onView()
  }}>view</NierButton>
}
