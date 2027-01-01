import { fetchApi } from './auth'
import path from 'node:path'
import { expect } from '@playwright/test'
import type { E2EServer } from './support'

export async function setCommonExtensions(server: E2EServer, harness: string, extensions: string[]) {
  const id = `${harness}-common`
  const definition = { name: harness === 'pi' ? 'Pi Common' : 'OMP Common', harness, bricks: [], skills: [], extensions,
    ...(harness === 'pi' && { prompts: [] }) }
  const response = await fetchApi(`${server.baseURL}/api/suites/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, files: { 'suite.json': { text: JSON.stringify(definition), hash: null } } }),
  })
  expect(response.status, await response.text()).toBe(200)
}

// Independent expectations for a standalone TUI session without a Feature.
export function managedArgs(root: string, harness: string, common?: string[]) {
  const dir = path.join(root, 'lib', 'extensions')
  const entries = [path.join(dir, `${harness}-connect-argo.mjs`), path.join(dir, `${harness}-herdr-agent-state.ts`),
    ...(harness === 'pi' ? [path.join(dir, 'pi-suite.mjs')] : []),
    ...common ?? [path.join(dir, `${harness}-model-cost.mjs`)]]
  return ['--no-extensions', '--no-skills', ...entries.flatMap(entry => ['--extension', entry]),
    ...(harness === 'pi' ? ['--extension', 'builtin:mcp', '--extension', 'builtin:tool-search',
      '--no-prompt-templates', '--pi-suite-config', expect.stringMatching(/[\\/]pi-suite\.json$/)] : [])]
}
