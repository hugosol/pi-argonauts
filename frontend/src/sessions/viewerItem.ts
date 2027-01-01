import type { ResendStatus, SessionTarget } from '../controllers/agentController'
import type { Annotations } from './ReaderQuestion'
import type { Note, ViewerCommand, ViewerEntry, ViewerResult } from './viewerState'

export type ViewerField = 'draft' | Pick<Note, 'messageId' | 'label'>
type Save = Extract<ViewerCommand, { action: 'draft' | 'annotate' }>
type Flush = 'now' | 'leaving' | 'reconnect'
type Change = {
  command: Save
  base: string
  interrupted: boolean
  timer?: number
  writing?: Promise<boolean>
}
type Client = {
  live: () => boolean
  publish: () => void
  post: (command: ViewerCommand, keepalive?: boolean) => Promise<ViewerResult>
}

function key(field: ViewerField) {
  return field === 'draft' ? field : JSON.stringify([field.messageId, field.label])
}

function heldValue(command?: Save): Note | string | undefined {
  if (command?.action !== 'annotate') return command?.text
  const { messageId, label, text } = command
  return { messageId, label, text }
}

function saved(entry: ViewerEntry, command: Save) {
  if (command.action === 'draft') return entry.text
  return entry.annotations.find(note => note.messageId === command.messageId && note.label === command.label)?.text ?? ''
}

function setAnswer(annotations: Map<string, Map<string, string>>, { messageId, label, text }: Note) {
  const answers = annotations.get(messageId) ?? new Map<string, string>()
  if (text.trim()) answers.set(label, text)
  else answers.delete(label)
  if (answers.size) annotations.set(messageId, answers)
  else annotations.delete(messageId)
}

// Keep the memoized transcript and unaffected messages out of draft edits and save acknowledgements.
function sameAnswers(previous: Annotations, messageId: string, answers: Map<string, string>) {
  const before = previous.get(messageId)
  if (before?.size !== answers.size) return false
  for (const [label, text] of answers) {
    if (before.get(label) !== text) return false
  }
  return true
}

export class ViewerItem {
  readonly target: SessionTarget
  private readonly changes = new Map<string, Change>()
  private focused?: string
  private held?: Note | string
  private annotations: Annotations = new Map()
  private operation?: 'collect' | 'send'
  private localReceipt?: ResendStatus | null
  private sent?: number
  private error?: string
  private removed = false

  constructor(public entry: ViewerEntry, private readonly client: Client) {
    const { harness, sessionId, displayName } = entry
    this.target = { harness, sessionId, displayName }
    this.refreshAnswers()
  }

  get dirty() { return this.changes.size > 0 }

  get status() {
    for (const change of this.changes.values()) {
      if (change.interrupted) return '未同步，请检查连接。恢复后将核对修改，也可继续编辑后重试。'
    }
    return this.error
  }

  get draft() {
    const text = this.changes.get('draft')?.command.text ?? (typeof this.held === 'string' ? this.held : this.entry.text)
    const receipt: ViewerEntry['receipt'] = this.operation === 'send' || this.entry.receipt === 'pending' ? 'pending'
      : this.localReceipt === undefined ? this.entry.receipt : this.localReceipt
    return { text, annotations: this.annotations, receipt: receipt ?? undefined, sent: this.sent }
  }

  update(next: ViewerEntry) {
    const previous = this.entry
    this.entry = next
    if (next.receipt !== previous.receipt || next.draftVersion !== previous.draftVersion) {
      this.localReceipt = undefined
      if (next.receipt === 'submitted' && !next.text && typeof this.held === 'string') this.held = undefined
    }
    const before = previous.annotations
    if (next.annotations.length !== before.length || next.annotations.some((note, i) => {
      const old = before[i]
      return note.messageId !== old.messageId || note.label !== old.label || note.text !== old.text
    })) {
      const held = this.held
      if (typeof held === 'object' &&
          !next.annotations.some(note => note.messageId === held.messageId && note.label === held.label)) {
        this.held = undefined
      }
      this.refreshAnswers()
    }
  }

  private refreshAnswers() {
    const notes = new Map<string, Map<string, string>>()
    for (const note of this.entry.annotations) setAnswer(notes, note)
    if (typeof this.held === 'object') setAnswer(notes, this.held)
    for (const { command } of this.changes.values()) {
      if (command.action === 'annotate') setAnswer(notes, command)
    }
    let changed = this.annotations.size !== notes.size
    const next = new Map(this.annotations)
    for (const messageId of next.keys()) if (!notes.has(messageId)) next.delete(messageId)
    for (const [messageId, answers] of notes) {
      if (sameAnswers(this.annotations, messageId, answers)) continue
      next.set(messageId, answers)
      changed = true
    }
    if (changed) this.annotations = next
  }

  focus(field: ViewerField | null) {
    const next = field === null ? undefined : key(field)
    if (this.focused === next) return
    this.focused = next
    const release = this.held
    this.held = next === undefined ? undefined : heldValue(this.changes.get(next)?.command)
    if (release === undefined) return
    if (typeof release === 'object') this.refreshAnswers()
    this.client.publish()
  }

  change(command: Save) {
    const field = key(command.action === 'draft' ? 'draft' : command)
    const change: Change = this.changes.get(field) ?? {
      command, base: saved(this.entry, command), interrupted: !this.client.live(),
    }
    change.command = command
    this.changes.set(field, change)
    if (field === this.focused) this.held = heldValue(command)
    if (command.action === 'draft') this.localReceipt = null
    else {
      const { messageId, label, text } = command
      const next = new Map(this.annotations)
      const answers = new Map(next.get(messageId))
      if (text.trim()) answers.set(label, text)
      else answers.delete(label)
      if (answers.size) next.set(messageId, answers)
      else next.delete(messageId)
      this.annotations = next
    }
    this.error = undefined
    window.clearTimeout(change.timer)
    if (!change.writing && command.text === saved(this.entry, command)) this.changes.delete(field)
    else if (this.client.live()) change.timer = window.setTimeout(() => void this.save(field, change), 300)
    this.client.publish()
  }

  interrupt() {
    for (const change of this.changes.values()) {
      window.clearTimeout(change.timer)
      change.interrupted = true
    }
  }

  discard() {
    this.removed = true
    for (const change of this.changes.values()) window.clearTimeout(change.timer)
    this.changes.clear()
    this.held = undefined
  }

  flush(mode: Flush = 'now') {
    const saves = []
    for (const [field, change] of this.changes) saves.push(this.save(field, change, mode))
    return Promise.all(saves).then(results => results.every(Boolean))
  }

  private async save(field: string, change: Change, mode: Flush = 'now'): Promise<boolean> {
    window.clearTimeout(change.timer)
    const command = change.command
    if (change.writing) {
      const accepted = await change.writing
      if (this.changes.get(field) !== change || change.command !== command) return accepted && !this.removed
      if (!accepted && mode !== 'reconnect') return false
      return this.save(field, change, mode)
    }
    const keepalive = mode === 'leaving'
    if (!this.client.live() && !keepalive) return false
    const current = saved(this.entry, command)
    if (current === command.text) {
      this.changes.delete(field)
      this.client.publish()
      return true
    }
    if (change.interrupted && current !== change.base && !keepalive) {
      const label = command.action === 'draft' ? '回复草稿' : `${command.label} 批注`
      if (!window.confirm(`${this.target.displayName} 的${label}已在其他设备修改。确定保留本机修改？取消将使用服务端内容。`)) {
        this.changes.delete(field)
        if (this.focused === field) this.held = undefined
        if (command.action === 'annotate') this.refreshAnswers()
        else this.localReceipt = undefined
        this.client.publish()
        return false
      }
      change.base = current
    }
    // Ordinary edits are last-writer-wins. Replays must also check the value at the server.
    const request = change.interrupted ? { ...command, expected: change.base } : command
    change.writing = this.client.post(request, keepalive).then(result => {
      change.writing = undefined
      if (this.removed) return false
      const current = saved(this.entry, command)
      if (result === 'ok' || current === command.text) {
        if (change.command === command) {
          this.changes.delete(field)
          if (command.action === 'annotate' && !current && this.focused === field) this.held = undefined
        } else change.base = command.text
        if (command.action === 'annotate' && current !== command.text) this.refreshAnswers()
        this.client.publish()
        return true
      }
      change.interrupted = true
      if (result === 'conflict' && !keepalive && current !== change.base) {
        return this.save(field, change)
      }
      this.client.publish()
      return false
    })
    return change.writing
  }

  private get sendConflict() {
    return this.annotations.size ? '请先汇总批注，再发送回复。' : '草稿已变更或正在发送，请核对后再试。'
  }

  async run(action: 'collect' | 'send') {
    if (this.operation || (action === 'send' && this.entry.receipt === 'pending')) return false
    const text = this.draft.text
    const savedVersion = this.changes.has('draft') ? undefined : this.entry.draftVersion
    if (action === 'send' && (this.annotations.size || !text.trim())) return false
    this.operation = action
    this.error = undefined
    this.client.publish()
    try {
      if (this.dirty && !await this.flush()) return false
      if (this.removed) return false
      if (!this.client.live()) {
        this.error = '连接已中断，请恢复连接后重试。'
        return false
      }
      const { id, draftVersion } = this.entry
      if (action === 'send' && (this.annotations.size || text !== this.entry.text || this.entry.receipt === 'pending' ||
          (savedVersion !== undefined && savedVersion !== draftVersion))) {
        this.error = this.sendConflict
        return false
      }
      const result = await this.client.post(action === 'send' ? { action, id, draftVersion } : { action, id })
      if (this.removed) return false
      if (result !== 'ok') {
        if (action === 'collect') this.error = '无法汇总批注，请核对会话和连接后重试。'
        else if (result === 'conflict') this.error = this.sendConflict
        else this.localReceipt = 'unknown'
        return false
      }
      if (action === 'collect') {
        this.held = undefined
        this.refreshAnswers()
      } else if (this.entry.receipt === 'submitted' && !this.entry.text && !this.changes.has('draft')) {
        this.sent = this.entry.draftVersion
      }
      return true
    } finally {
      this.operation = undefined
      if (!this.removed) this.client.publish()
    }
  }
}
