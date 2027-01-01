import type { ResendStatus, SessionTarget } from '../controllers/agentController'

export type Note = { messageId: string; label: string; text: string }

export type ViewerEntry = SessionTarget & {
  id: string
  text: string
  draftVersion: number
  historyCwd?: string
  contextUsage?: { tokens: number; contextWindow: number; provider?: string; budget?: number }
  annotations: Note[]
  receipt?: ResendStatus | 'pending' | null
}

export type ViewerSnapshot = { epoch: string; revision: number; entries: ViewerEntry[] }

export type ViewerResult = 'ok' | 'conflict' | 'failed' | 'stale' | { closeError: string }

export type ViewerCommand =
  | ({ action: 'open' } & SessionTarget)
  | { action: 'close'; id: string }
  | { action: 'remove'; id: string; confirmed: boolean }
  | { action: 'draft'; id: string; text: string; expected?: string }
  | ({ action: 'annotate'; id: string; order: string[]; expected?: string } & Note)
  | { action: 'collect'; id: string }
  | { action: 'send'; id: string; draftVersion: number }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNote(value: unknown): value is Note {
  return record(value) && typeof value.messageId === 'string' && typeof value.label === 'string' &&
    typeof value.text === 'string'
}

function isContextUsage(value: unknown): value is NonNullable<ViewerEntry['contextUsage']> {
  return record(value) && counter(value.tokens) && counter(value.contextWindow) && value.contextWindow > 0 &&
    (value.provider === undefined || (typeof value.provider === 'string' && value.provider.trim() !== '')) &&
    (value.budget === undefined || (value.provider !== undefined && counter(value.budget) &&
      value.budget > 0 && value.budget <= value.contextWindow))
}

function isEntry(value: unknown): value is ViewerEntry {
  return record(value) && typeof value.id === 'string' && (value.harness === 'pi' || value.harness === 'omp') &&
    typeof value.sessionId === 'string' && typeof value.displayName === 'string' && typeof value.text === 'string' &&
    counter(value.draftVersion) && Array.isArray(value.annotations) && value.annotations.every(isNote) &&
    (value.historyCwd === undefined || typeof value.historyCwd === 'string') &&
    (value.contextUsage === undefined || isContextUsage(value.contextUsage)) &&
    (value.receipt == null || value.receipt === 'pending' || value.receipt === 'submitted' ||
      value.receipt === 'unknown' || value.receipt === 'rejected' || value.receipt === 'unavailable')
}

export function isViewerSnapshot(value: unknown): value is ViewerSnapshot {
  return record(value) && typeof value.epoch === 'string' && counter(value.revision) &&
    Array.isArray(value.entries) && value.entries.every(isEntry)
}
