import type { ResendStatus, SessionIdentity } from '../../src/controllers/agentController'
import type { ViewerCommand, ViewerEntry, ViewerSnapshot } from '../../src/sessions/viewerState'

export function fakeViewer({ branch, send, close, open }: {
  open?: () => Promise<Response | void>
  branch?: (entry: ViewerEntry) => string[]
  send?: () => ResendStatus | Promise<ResendStatus> | Response
  close?: () => Promise<void> | { closeError: string }
} = {}) {
  const snapshot: ViewerSnapshot = { epoch: 'test', revision: 0, entries: [] }
  const sends: (SessionIdentity & { text: string })[] = []
  const removals: Extract<ViewerCommand, { action: 'remove' | 'close' }>[] = []

  function updateDraft(entry: ViewerEntry, text: string) {
    if (entry.text === text) return
    entry.text = text
    entry.draftVersion++
    if (entry.receipt !== 'pending') delete entry.receipt
  }

  async function post(command: ViewerCommand | { action: 'branch'; id: string }) {
    const { entries } = snapshot
    if (command.action === 'open') {
      if (open) {
        const failure = await open()
        if (failure) return failure
      }
      const { harness, sessionId, displayName } = command
      if (entries.some(item => item.harness === harness && item.sessionId === sessionId)) return Response.json(snapshot)
      entries.unshift({ id: `view-${snapshot.revision + 1}`, harness, sessionId, displayName, text: '', draftVersion: 0, annotations: [] })
    } else {
      if (command.action === 'remove' || command.action === 'close') removals.push(command)
      const entry = entries.find(item => item.id === command.id)
      if (!entry) return Response.json(snapshot, { status: 409 })
      switch (command.action) {
        case 'close':
        case 'remove': {
          if (command.action === 'close') {
            const failure = await close?.()
            if (failure) return Response.json(failure)
          } else if (!command.confirmed && (entry.text || entry.annotations.length)) {
            return Response.json(snapshot, { status: 409 })
          }
          const index = entries.indexOf(entry)
          if (index < 0) return Response.json(snapshot, { status: 409 })
          entries.splice(index, 1)
          break
        }
        case 'draft':
          if (command.expected !== undefined && command.expected !== entry.text) return Response.json(snapshot, { status: 409 })
          updateDraft(entry, command.text)
          break
        case 'annotate': {
          const { messageId, label, text, order, expected } = command
          const index = entry.annotations.findIndex(note => note.messageId === messageId && note.label === label)
          if (expected !== undefined && expected !== (entry.annotations[index]?.text ?? '')) return Response.json(snapshot, { status: 409 })
          if (index >= 0) entry.annotations.splice(index, 1)
          if (text.trim()) {
            const next = entry.annotations.findIndex(note => note.messageId === messageId && order.indexOf(note.label) > order.indexOf(label))
            entry.annotations.splice(next < 0 ? entry.annotations.length : next, 0, { messageId, label, text })
          }
          break
        }
        case 'branch':
        case 'collect': {
          if (!branch) throw new Error('Unexpected branch lookup')
          const ids = branch(entry)
          if (command.action === 'branch') return Response.json({ messageIds: ids.filter(id => entry.annotations.some(note => note.messageId === id)) })
          const notes = ids.flatMap(id => entry.annotations.filter(note => note.messageId === id))
          if (!notes.length) return Response.json(snapshot)
          const separator = entry.text && !entry.text.endsWith('\n') ? '\n' : ''
          updateDraft(entry, entry.text + separator + notes.map(note => `${note.label} ${note.text}\n`).join(''))
          entry.annotations = entry.annotations.filter(note => !ids.includes(note.messageId))
          break
        }
        case 'send': {
          sends.push({ harness: entry.harness, sessionId: entry.sessionId, text: entry.text })
          if (!send) throw new Error('Unexpected send')
          if (entry.draftVersion !== command.draftVersion || entry.receipt === 'pending') return Response.json(snapshot, { status: 409 })
          const result = send()
          if (result instanceof Response) return result
          entry.receipt = 'pending'
          snapshot.revision++
          const receipt = await result
          if (receipt === 'submitted' && entry.draftVersion === command.draftVersion) updateDraft(entry, '')
          entry.receipt = receipt
          break
        }
      }
    }
    snapshot.revision++
    return Response.json(snapshot)
  }

  function fetch(input: RequestInfo | URL, init?: RequestInit) {
    if (String(input) === '/api/sessions/viewer' && init?.method === 'POST') return post(JSON.parse(String(init.body)))
  }

  return { fetch, snapshot, sends, removals }
}
