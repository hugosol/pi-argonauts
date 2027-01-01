/// <reference lib="es2024.promise" />
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useViewerDocks } from '../../src/sessions/useViewerDocks'
import { dockRegistry } from '../support/dockRegistry'

const main = { id: 'team/product', path: 'C:\\work\\checkout' }
const linked = { id: 'team/review', path: 'D:\\work\\feature' }
const alias = 'd:/WORK/Feature//'
const summary = {
  path: linked.path, repository: true, conflict: false, linkedWorktree: true,
  sourceCandidates: [], merge: { kind: 'unset' },
}

function serveDocks(registry: () => Response | Promise<Response>, overview: (path: string, signal: AbortSignal) => Response | Promise<Response>) {
  const requests: string[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, location.origin)
    if (url.pathname === '/api/docks') {
      requests.push('registry')
      return registry()
    }
    const path = url.searchParams.get('dock')
    if (url.pathname === '/api/docks/overview' && path) {
      requests.push(path)
      return overview(path, init!.signal!)
    }
    requests.push(input)
    return new Response(null, { status: 404 })
  })
  return requests
}

afterEach(() => { vi.unstubAllGlobals() })

it('matches only complete Windows directories, disambiguates across all registrations and shares worktree reads across cwd spellings', async () => {
  const pending = Promise.withResolvers<Response>()
  const requests = serveDocks(
    () => Response.json(dockRegistry([main, linked, { id: 'other/review', path: 'F:\\unused' }])),
    path => path === linked.path ? pending.promise : Response.json({
      docks: [{ path, repository: true, branch: 'feature/test', conflict: false }],
    }),
  )
  const child = 'C:/work/checkout/subdir/'
  const { result, rerender } = renderHook(useViewerDocks, { initialProps: [alias, linked.path, alias, child], reactStrictMode: true })
  await waitFor(() => expect(result.current.get(alias)?.name).toBe('team/review'))
  expect(result.current.get(alias)?.kind).toBe('unknown')
  expect(result.current.get(child)).toEqual({ name: 'subdir', title: child })
  expect(requests).toEqual(['registry', linked.path])

  rerender([child, alias, main.path, linked.path])
  rerender([main.path, linked.path, alias])
  await act(async () => pending.resolve(Response.json({ docks: [summary] })))
  expect(result.current.has(child)).toBe(false)
  expect(result.current.get(alias)).toEqual({ name: 'team/review', kind: 'worktree', title: `team/review\n${alias}` })
  expect(result.current.get(linked.path)?.kind).toBe('worktree')
  expect(result.current.get(main.path)).toEqual({ name: 'product', kind: 'git', title: `team/product\n${main.path}` })
  rerender([])
  rerender([alias, main.path])
  expect(result.current.get(alias)?.kind).toBe('worktree')
  expect(requests).toEqual(['registry', linked.path, main.path])
})

it('uses the latest directories when registration finishes and never infers worktree status from a source Dock', async () => {
  const pending = Promise.withResolvers<Response>()
  const requests = serveDocks(() => pending.promise, () => new Response(null, { status: 503 }))
  const { result, rerender } = renderHook(useViewerDocks, { initialProps: [main.path] })
  rerender([alias])
  await act(async () => pending.resolve(Response.json(dockRegistry([main, { ...linked, sourceDockId: main.id }]))))
  rerender([linked.path])
  expect(result.current.get(linked.path)).toEqual({ name: 'review', kind: 'unknown', title: `team/review\n${linked.path}` })
  expect(requests).toEqual(['registry', linked.path])
})

it('distinguishes a plain directory from a Dock whose overview reported an error', async () => {
  serveDocks(() => Response.json(dockRegistry([main, linked])), path => Response.json({
    docks: [{ path, repository: false, conflict: false, error: path === linked.path ? '不可用' : undefined }],
  }))
  const { result } = renderHook(useViewerDocks, { initialProps: [main.path, linked.path] })
  await waitFor(() => expect(result.current.get(main.path)?.kind).toBe('folder'))
  expect(result.current.get(linked.path)?.kind).toBe('unknown')
})

it('falls back to the directory after a registry failure and reloads on the next mount only', async () => {
  const requests = serveDocks(() => new Response(null, { status: 503 }), () => Response.json({ docks: [summary] }))
  const first = renderHook(useViewerDocks, { initialProps: [alias] })
  await act(async () => first.rerender([alias, alias]))
  expect(first.result.current.get(alias)).toEqual({ name: 'Feature', title: alias })
  expect(requests).toEqual(['registry'])
  first.unmount()
  const second = renderHook(useViewerDocks, { initialProps: [alias] })
  await act(async () => second.rerender([alias]))
  expect(requests).toEqual(['registry', 'registry'])
})

it('aborts in-flight worktree reads when leaving Viewer', async () => {
  const pending = Promise.withResolvers<Response>()
  let signal: AbortSignal | undefined
  serveDocks(() => Response.json(dockRegistry([linked])), (_, requestSignal) => {
    signal = requestSignal
    return pending.promise
  })
  const { unmount } = renderHook(useViewerDocks, { initialProps: [alias] })
  await waitFor(() => expect(signal?.aborted).toBe(false))
  unmount()
  expect(signal?.aborted).toBe(true)
  pending.resolve(Response.json({ docks: [summary] }))
})
