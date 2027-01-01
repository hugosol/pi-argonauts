import { fetchApi } from '../../support/auth'
import path from 'node:path'
import { expect } from '@playwright/test'
import type { E2EServer } from '../../support/support'
import { jsonPost } from '../../support/ui'

export async function registerServiceCanary(server: E2EServer) {
  const command = 'cmd.exe /d /c "echo invoked>service-executed.txt"'
  await jsonPost(server.baseURL, '/api/services', {
    name: 'Scheduler canary', description: '', workingDirectory: server.cwd, useProxy: false,
    startCommand: command, stopCommand: command, urlMode: 'none', urls: [], urlCommand: '', urlPattern: '',
  })
  const response = await fetchApi(`${server.baseURL}/api/services`)
  expect(response.ok).toBe(true)
  const { services } = await response.json()
  expect(services).toEqual([expect.objectContaining({ id: expect.any(String), name: 'Scheduler canary' })])
  return {
    marker: path.join(server.cwd, 'service-executed.txt'),
    startPath: `/api/services/${encodeURIComponent(services[0].id)}/start`,
  }
}
