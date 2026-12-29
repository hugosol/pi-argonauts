import { expect } from '@playwright/test'
import { historySnapshot, type HistorySnapshot } from '../../support/history'
import type { E2EServer } from '../../support/support'

export function expectOnlyConnectionTimeChanged(
  server: E2EServer, before: HistorySnapshot, harness: 'pi' | 'omp', sessionId: string,
) {
  const index = before.sessions.findIndex(row => row.harness === harness && row.session_id === sessionId)
  expect(index).toBeGreaterThanOrEqual(0)
  const after = historySnapshot(server)
  const connectedAt = after.sessions[index].last_connected_at
  expect(connectedAt).toBeGreaterThan(Number(before.sessions[index].last_connected_at))
  expect(after).toEqual({
    agents: before.agents,
    sessions: before.sessions.map((row, i) => i === index ? { ...row, last_connected_at: connectedAt } : row),
  })
}
