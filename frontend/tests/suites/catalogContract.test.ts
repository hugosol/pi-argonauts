import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkBrick, readBricks, readDefinitionIssues, readSuite, readSuiteRemoval, readBrickSetup, suiteRequest, type Suite } from '../../src/controllers/suiteController'

const omp = {
  suiteType: 'feature', id: 'tools-pi', name: '源入口工具', harness: 'omp',
  skills: ['../skill collections', './skills/review'], extensions: ['../omp native package', './entry.ts'],
} satisfies Suite
const pi = {
  suiteType: 'feature', id: 'plain_tools', name: '源入口工具', harness: 'pi', skills: ['../skills/review'],
  extensions: ['../pi/entry.ts', '${core.agent.toolkit}/pi/extra.ts'], prompts: ['../prompts/review.md'], codemode: 'only',
} satisfies Suite
const list = {
  suites: [omp, pi, { id: 'pi-system', suiteType: 'system', name: 'Pi System', harness: 'pi', skills: [], prompts: [], extensions: [] }],
  errors: [{ id: 'broken', message: 'mcp.json 无效' }],
}

function respond(body: unknown, status = 200) {
  vi.stubGlobal('fetch', async () => Response.json(body, { status }))
}

afterEach(() => vi.unstubAllGlobals())

describe('Suite package HTTP responses', () => {
  it('accepts duplicate names and preserves host, paths and isolated errors regardless of ID suffix', async () => {
    respond(list)
    expect(await suiteRequest()).toEqual(list)
  })

  it.each([
    { ...list, errors: undefined }, { ...list, errors: [{ id: 'bad' }] },
    { ...list, fixedExtensions: [] }, { ...list, mcp: [] },
    { ...list, nativeNames: { 'tools-pi': { mcp: { search: {} } } } },
    { ...list, nativeNames: { 'tools-pi': { lsp: [null] } } },
    ...[
      { ...pi, suiteType: undefined }, { ...pi, suiteType: 'fixed' }, { ...pi, suiteType: 'common' }, { ...pi, suiteType: 'system' },
      { ...omp, icon: [] }, { ...pi, description: null }, { ...omp, suiteType: 'common', icon: 'mage' },
      { ...omp, skills: [{ kind: 'skill', path: '../legacy' }] }, { ...omp, skills: undefined },
      { ...pi, skills: [false] }, { ...omp, extensions: { omp: [] } }, { ...omp, harnesses: ['omp'] },
      { ...omp, prompts: [] }, { ...omp, codemode: 'on' }, { ...omp, lsp: [] },
      { ...omp, dap: [] }, { ...pi, mcp: ['search'] }, { ...pi, prompts: undefined },
      { ...pi, codemode: undefined }, { ...pi, codemode: 'off' }, { ...pi, name: ' ' },
      ...['', ' ', '../escape', 'folder/name', 'tools.name', '工具'].map(id => ({ ...omp, id })),
    ].map(suite => ({ ...list, suites: [suite] })),
  ])('rejects incomplete or obsolete Suite responses: %j', async response => {
    respond(response)
    await expect(suiteRequest()).rejects.toThrow()
  })

  it.each([
    { brickType: undefined }, { brickType: 'system' }, { condition: [] }, { extensions: null }, { prompts: [false] }, { lspServers: [] }, { dapAdapters: { cpp: 'invalid' } },
    { sources: undefined, source: 'https://example.org/project' }, { sources: null },
    { sources: [{ role: 'mirror', url: 'https://example.org/project' }] },
    { sources: [{ role: 'upstream', url: 'javascript:alert(1)' }] },
    { sources: [{ role: 'adaptation', url: 'https:///missing-host' }] },
    { sources: [{ role: 'upstream', url: 'https://invalid host' }] },
  ])(
    'rejects malformed Brick data instead of presenting partial capabilities: %j', async invalid => {
      respond({ bricks: [{ brickType: 'feature', id: 'test', name: 'Test', harnesses: ['omp'], suites: [], sources: [], skills: [], extensions: [],
        prompts: [], mcpServers: {}, lspServers: {}, dapAdapters: {}, ...invalid }], errors: [] })
      await expect(readBricks()).rejects.toThrow()
    },
  )

  it('does not claim an invalid Brick has no users when the references are missing', async () => {
    const errors = [{ id: 'broken', message: '无效' }]
    respond({ suites: [], bricks: errors })
    await expect(readDefinitionIssues()).rejects.toThrow()
    respond({ bricks: [], errors })
    await expect(readBricks()).rejects.toThrow()
  })

  it('reads Builtin setup and checks the selected Brick without submitting probe options', async () => {
    const requests: [string, string, unknown][] = []
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      requests.push([init.method ?? 'GET', path, init.body])
      return Response.json(init.method === 'POST' ? { warnings: ['missing resource'] } : { files: {} })
    })
    expect(await readBrickSetup('pi-connect-argo')).toEqual({})
    expect(await checkBrick('tools')).toEqual({ warnings: ['missing resource'] })
    expect(requests).toEqual([
      ['GET', '/api/bricks/pi-connect-argo/setup', undefined], ['POST', '/api/bricks/tools/check', undefined],
    ])
  })

  it('distinguishes an absent declaration from an empty one and rejects non-document data', async () => {
    respond({ files: { 'setup.md': '' } })
    expect(await readBrickSetup('docs')).toEqual({ 'setup.md': '' })
    respond({ files: [] })
    await expect(readBrickSetup('docs')).rejects.toThrow()
    respond({ files: { 'setup.toml': null } })
    await expect(readBrickSetup('docs')).rejects.toThrow()
    respond({ files: { 'tasks.json': '{}' } })
    await expect(readBrickSetup('docs')).rejects.toThrow()
  })

  const origin = { id: 'same', name: 'Task', path: 'tools/tasks.json', index: 0 }
  const removal = { revision: 'current', removed: [origin], retained: [], unreadable: [] }
  it.each([
    { ...removal, revision: '' }, { ...removal, removed: undefined }, { ...removal, retained: null },
    { ...removal, unreadable: [{ path: 'bad/tasks.json' }] }, { ...removal, unreadable: undefined },
    { ...removal, removed: [{ ...origin, path: '' }] }, { ...removal, retained: [{ ...origin, name: undefined }] },
    { ...removal, removed: [{ ...origin, index: -1 }] }, { ...removal, retained: [{ ...origin, index: 0.5 }] },
  ])('rejects a removal preview without a revision or complete origins: %j', async response => {
    respond(response)
    await expect(readSuiteRemoval('tools')).rejects.toThrow()
  })

  it('distinguishes a stale edit from an invalid draft and retains the server explanation', async () => {
    respond({ code: 'suite-conflict', message: 'mcp.json 已由其他用户修改' }, 409)
    const changes = { id: 'broken', suiteType: 'feature', files: { 'mcp.json': { text: '', hash: 'a'.repeat(64) } } }
    await expect(suiteRequest('PUT', 'broken', changes)).rejects.toMatchObject({ code: 'suite-conflict', message: 'mcp.json 已由其他用户修改' })
  })

  it('keeps malformed raw files available for repair without parsing their contents', async () => {
    const detail = { id: 'broken', suiteType: 'feature', files: {
      'suite.json': { text: '{"name": "unfinished"', hash: 'a'.repeat(64) },
      'mcp.json': { text: '{\r\n', hash: 'b'.repeat(64) },
    } }
    respond(detail)
    expect(await readSuite('broken')).toEqual(detail)
  })

  it.each([
    { 'suite.json': { text: '{}' } },
    { 'suite.json': { text: '{}', hash: null } },
    { 'suite.json': { text: {}, hash: 'a'.repeat(64) } },
    { 'suite.json': { text: '{}', hash: 'a'.repeat(64) }, 'extra.json': { text: '{}', hash: 'b'.repeat(64) } },
  ])('refuses an unsafe edit snapshot: %j', async files => {
    respond({ id: 'broken', suiteType: 'feature', files })
    await expect(readSuite('broken')).rejects.toThrow()
  })

  it.each([{}, { warnings: 'not a list' }, { warnings: [null] }])('does not present a malformed check as successful: %j', async response => {
    respond(response)
    await expect(checkBrick('broken')).rejects.toThrow()
  })
})
