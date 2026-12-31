/// <reference lib="es2024.promise" />
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SuitesPanel } from '../../src/suites/SuitesPanel'

const empty = { suites: [], errors: [] }
const extraResources = { extensions: [], prompts: [], lspServers: {}, dapAdapters: {} }
const desktop = {
  ...extraResources, brickType: 'feature', id: 'desktop', name: '桌面', harnesses: ['pi', 'omp'], description: '操作窗口',
  sources: [
    { role: 'upstream', url: 'https://example.org/project' },
    { role: 'adaptation', url: 'https://example.org/window-fork' },
    { role: 'upstream', url: 'http://example.org/capture' },
  ],
  skills: ['./skills'], mcpServers: { click: { command: '${environment.example.python}', args: ['-m', 'click'] } }, suites: [],
}
const catalog = {
  bricks: [desktop, {
    brickType: 'feature', id: 'debug', name: '调试', description: '原生调试', sources: [], harnesses: ['omp'], skills: [], mcpServers: {}, suites: ['dev-omp'],
    extensions: ['tools/debugger.ts'], prompts: [], lspServers: { rustAnalyzer: { command: 'rust-analyzer' } },
    dapAdapters: { codeLLDB: { command: 'codelldb' } },
  }],
  errors: [{ id: 'broken', message: '无法解析 brick.json', suites: ['dev-omp'] }],
}

const environment = {
  running: false, checkedAt: 1234, confirmation: null, dependencies: [], errors: [],
  bricks: [
    { id: 'debug', name: '调试', dependencies: [], issues: [], state: 'passed' },
    { id: 'desktop', name: '桌面', dependencies: ['features.python'], issues: ['desktop/setup.toml 无法解析'], state: 'invalid' },
  ],
}

type Changes = { id: string; files: Record<string, { text: string; hash: string | null }> }

function openPanel(active: 'suite' | 'brick', routes: Record<string, () => unknown> = {}, save?: (body: Changes) => unknown) {
  vi.stubGlobal('scrollTo', vi.fn())
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queueMicrotask(() => callback(performance.now())))
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const reads: Record<string, () => unknown> = {
    '/api/suites': () => empty, '/api/bricks': () => catalog, '/api/config/environment': () => environment,
    '/api/bricks/desktop/setup': () => ({ files: {} }), '/api/bricks/debug/setup': () => ({ files: {} }),
    '/api/bricks/writer/setup': () => ({ files: {} }),
    ...routes,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    let result: unknown
    if (method === 'PUT' && url.startsWith('/api/suites/') && save) result = save(JSON.parse(String(init?.body)))
    else if (method === 'GET' || (method === 'POST' && (url === '/api/suite-definitions/reload' || /^\/api\/bricks\/[^/]+\/check$/.test(url)))) result = await reads[url]?.()
    if (result === undefined) throw new Error(`Unexpected request: ${method} ${url}`)
    return result instanceof Response ? result : Response.json(result)
  }))
  return render(<SuitesPanel active={active} />)
}

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.unstubAllGlobals()
})

const button = (name: string) => screen.getByRole('button', { name })
const region = (name: string) => within(screen.getByRole('region', { name }))

const owned = { name: '开发', harness: 'omp', bricks: ['desktop', 'debug'], skills: ['./mine'], extensions: [] }
const suite = { id: 'dev', suiteType: 'feature', ...owned, skills: ['./skills', './debug', './mine'] }
const list = { ...empty, suites: [suite], nativeNames: { dev: { mcp: ['click'] } } }
const files = { 'suite.json': { text: JSON.stringify(owned), hash: 'v1' } }
const composition = {
  ...extraResources,
  skills: [{ suiteId: 'dev', path: './skills', brickId: 'desktop' }, { suiteId: 'dev', path: './debug', brickId: 'debug' }, { suiteId: 'dev', path: './mine' }],
  mcpServers: { click: { suiteId: 'dev', config: { command: 'debug-click' }, brickId: 'debug' } },
}
const routes = { '/api/suites': () => list, '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', files, composition }) }

const common = { name: 'Pi Common', harness: 'pi', bricks: ['pi-model-cost', 'missing'], skills: [], extensions: [], prompts: ['team.md'] }
const system = { name: 'Pi System', harness: 'pi', bricks: ['pi-connect-argo'], skills: [], extensions: [], prompts: [] }
const fixed = [
  { id: 'pi-common', suiteType: 'common', ...common },
  { id: 'pi-system', suiteType: 'system', ...system },
]
const mixed = { ...list, suites: [...fixed, suite] }
const resources = { ...extraResources, skills: [], mcpServers: {} }

it('keeps the catalog or the previous Suite usable after a failed inspection', async () => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  openPanel('suite', { ...routes, '/api/suites': () => mixed,
    '/api/suites/pi-common': vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
  })
  fireEvent.click(await screen.findByLabelText('显示固定 Suite'))
  fireEvent.click(button('Pi Common · pi-common'))
  expect(region('Suite 列表').getByRole('article', { busy: true })).toHaveTextContent('Pi Common')
  const failure = () => Response.json({ message: '读取失败' }, { status: 500 })
  first.resolve(failure())
  expect(await screen.findByRole('alert')).toHaveTextContent(/Pi Common.*读取失败/)
  fireEvent.click(button('开发 · dev'))
  const edit = await screen.findByRole('button', { name: '编辑 Suite' })
  fireEvent.click(button('Pi Common · pi-common'))
  expect(button('Pi Common · pi-common')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('heading', { name: '开发' })).toBeVisible()
  expect(edit).toBeDisabled()
  second.resolve(failure())
  expect(await screen.findByRole('alert')).toHaveTextContent(/Pi Common.*读取失败/)
  expect(button('开发 · dev')).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(edit)
  expect(screen.getByLabelText('Suite 名称')).toHaveValue('开发')
})

it('ignores late Suite reads after switching again, reselecting the displayed item, or returning', async () => {
  const stale = Promise.withResolvers<Response>()
  const cancelled = Promise.withResolvers<Response>()
  const back = Promise.withResolvers<Response>()
  const readDev = vi.fn(routes['/api/suites/dev'])
  openPanel('suite', { '/api/suites': () => mixed, '/api/suites/dev': readDev,
    '/api/suites/pi-common': vi.fn().mockReturnValueOnce(stale.promise).mockReturnValueOnce(cancelled.promise).mockReturnValueOnce(back.promise),
    '/api/suites/pi-system': () => ({ id: 'pi-system', suiteType: 'system', composition: resources,
      files: { 'suite.json': { text: JSON.stringify(system), hash: 'v1' } } }),
  })
  fireEvent.click(await screen.findByLabelText('显示固定 Suite'))
  fireEvent.click(button('开发 · dev'))
  await screen.findByRole('button', { name: '编辑 Suite' })
  fireEvent.click(button('开发 · dev'))
  expect(readDev).toHaveBeenCalledTimes(1)
  fireEvent.click(button('Pi Common · pi-common'))
  fireEvent.click(button('Pi System · pi-system'))
  const heading = await screen.findByRole('heading', { name: 'Pi System' })
  const response = () => Response.json({ id: 'pi-common', suiteType: 'common', composition: resources,
    files: { 'suite.json': { text: JSON.stringify(common), hash: 'v1' } } })
  await act(async () => stale.resolve(response()))
  expect(heading).toBeVisible()
  fireEvent.click(button('Pi Common · pi-common'))
  fireEvent.click(button('Pi System · pi-system'))
  await act(async () => cancelled.reject(new Error('已取消')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(heading).toBeVisible()
  fireEvent.click(button('Pi Common · pi-common'))
  fireEvent.click(button('返回 Suite 列表'))
  await act(async () => back.resolve(response()))
  expect(screen.getByRole('region', { name: 'Suite 列表' })).toBeVisible()
})

it('keeps fixed Suites out of the default list and shows System conditions without offering file operations', async () => {
  openPanel('suite', { ...routes, '/api/suites': () => mixed, '/api/suites/pi-system': () => ({
    id: 'pi-system', suiteType: 'system', files: { 'suite.json': { text: JSON.stringify(system), hash: 'v1' } },
    composition: { ...resources, extensions: [{ suiteId: 'pi-system', brickId: 'pi-connect-argo', path: 'connect.mjs', condition: '受管接入' }] },
  }) })
  await screen.findByRole('button', { name: '开发 · dev' })
  expect(screen.queryByRole('button', { name: /Pi System|Pi Common/ })).toBeNull()
  fireEvent.click(screen.getByLabelText('显示固定 Suite'))
  fireEvent.click(button('Pi'))
  expect(screen.queryByRole('button', { name: '开发 · dev' })).toBeNull()
  expect(button('Pi Common · pi-common')).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'system' } })
  expect(screen.queryByRole('button', { name: 'Pi Common · pi-common' })).toBeNull()
  fireEvent.click(button('Pi System · pi-system'))
  const form = await screen.findByRole('form', { name: 'Suite 概览' })
  expect(form).toHaveTextContent(/System.*产品.*只读/)
  expect(within(form).queryByRole('button', { name: /编辑 Suite|删除 Suite|配置说明/ })).toBeNull()
  expect(within(form).queryByRole('switch')).toBeNull()
  fireEvent.click(button('Extensions'))
  expect(region('Extensions').getByRole('listitem')).toHaveTextContent(/pi-system.*pi-connect-argo.*受管接入.*connect.mjs/)
})

it('edits all Common files together without persisting a codemode or losing a valid peer of a failed Brick', async () => {
  const mcp = '{"mcpServers":{"keep":{"command":"team"}}}'
  const save = vi.fn((_body: Changes) => mixed)
  openPanel('suite', { ...routes, '/api/suites': () => mixed, '/api/suites/pi-common': () => ({
    id: 'pi-common', suiteType: 'common', files: {
      'suite.json': { text: JSON.stringify(common), hash: 'v1' }, 'mcp.json': { text: mcp, hash: 'v2' },
    }, brickError: 'Brick missing 不存在', composition: { ...resources,
      extensions: [{ suiteId: 'pi-common', brickId: 'pi-model-cost', path: 'cost.mjs' }],
      mcpServers: { keep: { suiteId: 'pi-common', config: { command: 'team' } } },
    },
  }) }, save)
  fireEvent.click(await screen.findByLabelText('显示固定 Suite'))
  fireEvent.click(button('Pi Common · pi-common'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Brick missing 不存在')
  expect(button('Extensions')).toHaveTextContent('cost.mjs')
  expect(screen.queryByRole('button', { name: /删除 Suite|配置说明/ })).toBeNull()
  fireEvent.click(button('编辑 Suite'))
  expect(screen.queryByLabelText('Suite 名称')).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.click(button('移除 Brick missing'))
  fireEvent.click(button('Prompt Templates'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt templates' }), { target: { value: '' } })
  fireEvent.click(button('保存 Suite'))
  await screen.findByText('Suite 已保存。')
  const change = save.mock.calls[0][0]
  expect(change.files).toEqual({ 'suite.json': { text: expect.any(String), hash: null }, 'mcp.json': { text: mcp, hash: null } })
  expect(JSON.parse(change.files['suite.json'].text)).toEqual({ ...common, bricks: ['pi-model-cost'], prompts: [] })
})

it('shows the saved effective composition separately from the editable Feature and keeps Common-owned entries read-only', async () => {
  const effectiveComposition = { ...composition,
    skills: [{ suiteId: 'omp-common', path: './mine' }, ...composition.skills.slice(0, 2)],
    mcpServers: { ...composition.mcpServers, team: { suiteId: 'omp-common', config: { command: 'shared-tool' } } },
  }
  const save = vi.fn((_body: Changes) => list)
  openPanel('suite', { ...routes, '/api/suites/dev': () => ({ ...routes['/api/suites/dev'](), effectiveComposition }) }, save)
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  const toggle = await screen.findByLabelText('显示固定资源')
  expect(toggle).not.toBeChecked()
  fireEvent.click(button('Skills'))
  expect(region('Skills').getAllByRole('listitem')[2]).toHaveTextContent(/dev.*Suite 自有.*mine/)
  fireEvent.click(toggle)
  expect(region('Skills').getAllByRole('listitem')[0]).toHaveTextContent(/omp-common.*Suite 自有.*mine/)
  fireEvent.click(button('编辑 Suite'))
  expect(region('Skills').getByRole('textbox')).toHaveValue('./mine')
  expect(region('Skills').getAllByRole('listitem')[0]).toHaveTextContent('omp-common')
  fireEvent.click(button('收起'))
  fireEvent.click(button('MCP'))
  expect(region('MCP').getByText(/shared-tool/)).toBeVisible()
  expect(await region('MCP').findByRole('textbox')).toHaveValue('')
  fireEvent.change(screen.getByLabelText('Suite 名称'), { target: { value: '新版' } })
  fireEvent.click(button('保存 Suite'))
  await screen.findByText('Suite 已保存。')
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual({ ...owned, name: '新版' })
})

it('searches by purpose and preserves a newer icon while editing just the description', async () => {
  const profile = { icon: 'future-role', description: '追踪代码调用' }
  const saved = { ...list, suites: [{ ...suite, ...profile }] }
  const save = vi.fn((_body: Changes) => saved)
  openPanel('suite', {
    '/api/suites': () => saved,
    '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', composition,
      files: { 'suite.json': { text: JSON.stringify({ ...owned, ...profile }), hash: 'v1' } } }),
  }, save)
  const search = await screen.findByRole('searchbox', { name: '搜索 Suite' })
  fireEvent.change(search, { target: { value: '无匹配' } })
  expect(screen.queryByRole('button', { name: '开发 · dev' })).toBeNull()
  fireEvent.change(search, { target: { value: '追踪' } })
  fireEvent.click(button('开发 · dev'))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Suite' }))
  expect(button('选择 Suite 图标，当前骑士')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Suite 描述'), { target: { value: '定位调用方' } })
  fireEvent.click(button('保存 Suite'))
  await screen.findByText('Suite 已保存。')
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual({ ...owned, icon: profile.icon, description: '定位调用方' })
})

it('keeps every saved Skill source in order and edits only the Suite paths', async () => {
  openPanel('suite', routes)
  fireEvent.change(await screen.findByRole('searchbox', { name: '搜索 Suite' }), { target: { value: './skills' } })
  expect(button('开发 · dev · Skills')).toBeEnabled()
  fireEvent.click(button('开发 · dev'))
  await screen.findByRole('button', { name: '编辑 Suite' })
  const refs = region('Brick 引用')
  const problem = await refs.findByRole('button', { name: '查看 Brick desktop 详情' })
  expect(problem).toHaveAccessibleDescription(/检查项有误.*desktop\/setup.toml 无法解析/)
  expect(problem).toHaveTextContent('!')
  expect(button('查看 Brick debug 详情')).toHaveTextContent(/调试.*debug/)
  expect(screen.queryByRole('button', { name: /配置说明|检查配置|检查资源入口/ })).toBeNull()
  expect(button('Skills')).toHaveAccessibleDescription('3 个来源')
  for (const source of ['desktop', 'debug', 'Suite 自有']) expect(button('Skills')).toHaveTextContent(source)
  fireEvent.click(button('Skills'))
  const entries = region('Skills').getAllByRole('listitem')
  expect(entries).toHaveLength(3)
  for (const [i, source] of ['desktop', 'debug', 'Suite 自有'].entries()) {
    expect(entries[i]).toHaveTextContent(source)
    expect(entries[i]).toHaveTextContent(['./skills', './debug', './mine'][i])
  }
  fireEvent.click(button('编辑 Suite'))
  expect(region('Skills').getByRole('textbox')).toHaveValue('./mine')
  expect(region('Skills').getByText('desktop')).toBeVisible()
  expect(region('Skills').getByText('debug')).toBeVisible()
})

it.each([
  ['extensions', 'Extensions', 'extension 路径', 'tools/shared.ts', 'tools/mine.ts'],
  ['prompts', 'Prompt Templates', 'Prompt templates', 'templates/shared.md', 'templates/mine.md'],
])('keeps inherited %s in order and out of the saved Suite document', async (key, title, label, shared, mine) => {
  const raw = { name: '窗口', harness: 'pi', codemode: 'on', skills: [], extensions: [], prompts: [], bricks: ['desktop', 'play'], [key]: [mine] }
  const summary = { ...empty, suites: [{ ...raw, id: 'dev', suiteType: 'feature', [key]: [shared, 'play/' + shared, mine] }] }
  const save = vi.fn((_body: Changes) => summary)
  openPanel('suite', {
    '/api/suites': () => summary,
    '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', files: { 'suite.json': { hash: 'v1', text: JSON.stringify(raw) } },
      composition: { ...extraResources, skills: [], mcpServers: {}, [key]: [
        { suiteId: 'dev', path: shared, brickId: 'desktop' }, { suiteId: 'dev', path: 'play/' + shared, brickId: 'play' }, { suiteId: 'dev', path: mine },
      ] } }),
  }, save)
  fireEvent.change(await screen.findByRole('searchbox', { name: '搜索 Suite' }), { target: { value: shared } })
  expect(button(`窗口 · dev · ${title}`)).toBeEnabled()
  fireEvent.click(button('窗口 · dev'))
  const tile = await screen.findByRole('button', { name: title })
  for (const origin of ['desktop', 'play', 'Suite 自有']) expect(tile).toHaveTextContent(origin)
  fireEvent.click(tile)
  const items = region(title).getAllByRole('listitem')
  expect(items).toHaveLength(3)
  expect(items[0]).toHaveTextContent('desktop' + shared)
  expect(items[1]).toHaveTextContent('play' + 'play/' + shared)
  expect(items[2]).toHaveTextContent('Suite 自有' + mine)
  fireEvent.click(button('编辑 Suite'))
  const input = region(title).getByRole('textbox', { name: label })
  expect(input).toHaveValue(mine)
  expect(input).toHaveAccessibleDescription(/部署根目录/)
  fireEvent.change(input, { target: { value: 'new/' + mine } })
  fireEvent.click(button('保存 Suite'))
  await screen.findByText('Suite 已保存。')
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual({ ...raw, [key]: ['new/' + mine] })
})

it.each([
  ['lspServers', 'servers', 'LSP', 'lsp.json'],
  ['dapAdapters', 'adapters', 'DAP', 'dap.json'],
])('searches composed %s by name but opens only the raw Suite file in the editor', async (key, map, title, filename) => {
  const text = JSON.stringify({ [map]: { local: { command: 'mine' } } }) + '\n'
  openPanel('suite', {
    '/api/suites': () => ({ ...list, nativeNames: { dev: { [title.toLowerCase()]: ['shared', 'local'] } } }),
    '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', files: { ...files, [filename]: { text, hash: 'v2' } },
      composition: { ...composition, [key]: {
        shared: { suiteId: 'dev', config: { command: 'inherited' }, brickId: 'debug' }, local: { suiteId: 'dev', config: { command: 'mine' } },
      } } }),
  })
  fireEvent.change(await screen.findByRole('searchbox', { name: '搜索 Suite' }), { target: { value: 'shared' } })
  expect(button(`开发 · dev · ${title}`)).toBeEnabled()
  fireEvent.click(button('开发 · dev'))
  const tile = await screen.findByRole('button', { name: title })
  expect(tile).toHaveTextContent('debug')
  expect(tile).toHaveTextContent('Suite 自有')
  fireEvent.click(tile)
  const detail = region(title)
  expect(detail.getByText('shared')).toHaveTextContent('debug')
  expect(detail.getByText('local')).toHaveTextContent('Suite 自有')
  fireEvent.click(button('查看原文'))
  expect(detail.getByText(/mine/).textContent).toBe(text)
  expect(detail.queryByText(/inherited/)).toBeNull()
  fireEvent.click(button('编辑 Suite'))
  expect(await detail.findByRole('textbox', { name: filename })).toHaveValue(text)
  expect(detail.getByText(/inherited/)).toBeVisible()
})

it('filters related Bricks by the full category and keeps owned entries independent of references', async () => {
  const mine = Array.from({ length: 5 }, (_, i) => ({ suiteId: 'dev', path: './own-' + i }))
  openPanel('suite', { ...routes, '/api/suites/dev': () => ({ ...routes['/api/suites/dev'](), composition: {
    ...resources, skills: [...mine, composition.skills[1]], mcpServers: { local: { suiteId: 'dev', config: {} } },
  } }) })
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  await screen.findByRole('button', { name: '查看 Brick desktop 详情' })
  expect(button('Skills')).not.toHaveTextContent('debug')
  fireEvent.click(button('Skills'))
  expect(region('相关 Bricks').getByRole('listitem')).toHaveTextContent('debug')
  expect(screen.queryByRole('button', { name: '查看 Brick desktop 详情' })).toBeNull()
  fireEvent.click(button('收起'))
  expect(button('Skills')).toHaveFocus()
  expect(region('Brick 引用').getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(button('MCP'))
  expect(region('MCP').getByText('local')).toHaveTextContent('Suite 自有')
  expect(screen.queryByRole('region', { name: '相关 Bricks' })).toBeNull()
  fireEvent.click(button('编辑 Suite'))
  expect(region('Brick 引用').getAllByRole('listitem')).toHaveLength(2)
})

it('shows only the winning MCP declarations and keeps raw viewing, copying and editing tied to the Suite file', async () => {
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const text = '{"mcpServers":{"click":{"command":"suite-click"}}}\n'
  openPanel('suite', { ...routes, '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', files: { ...files, 'mcp.json': { text, hash: 'v2' } },
    composition: { ...composition, mcpServers: {
      click: { suiteId: 'dev', config: { command: 'suite-click' } }, lookup: { suiteId: 'dev', config: { command: 'debug-lookup' }, brickId: 'debug' },
    } } }) })
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  const mcp = await screen.findByRole('button', { name: 'MCP' })
  expect(mcp).toHaveAccessibleDescription('2 个服务')
  expect(mcp).toHaveTextContent('debug')
  expect(mcp).toHaveTextContent('Suite 自有')
  fireEvent.click(mcp)
  const detail = region('MCP')
  expect(detail.getByText('click')).toHaveTextContent('Suite 自有')
  expect(detail.getByText('lookup')).toHaveTextContent('debug')
  expect(detail.getByText(/debug-lookup/)).toBeVisible()
  expect(detail.queryByText(/debug-click/)).toBeNull()
  fireEvent.click(button('查看原文'))
  expect(detail.getByText(/suite-click/).textContent).toBe(text)
  expect(detail.queryByText(/debug-lookup/)).toBeNull()
  fireEvent.click(button('复制'))
  expect(writeText).toHaveBeenCalledWith(text)
  fireEvent.click(button('编辑 Suite'))
  expect(await detail.findByRole('textbox', { name: 'mcp.json' })).toHaveValue(text)
  expect(detail.getByText(/debug-lookup/)).toBeVisible()
  expect(detail.getByText('debug')).toBeVisible()
})

it('offers only compatible new Bricks, saves ordered IDs and refreshes inherited MCP only after save', async () => {
  const pi = { name: '窗口', harness: 'pi', codemode: 'only', prompts: [], skills: [], extensions: [], bricks: ['desktop'] }
  const before = { id: 'dev', suiteType: 'feature', files: { 'suite.json': { hash: 'v1', text: JSON.stringify(pi) } },
    composition: { ...extraResources, skills: [{ suiteId: 'dev', path: './skills', brickId: 'desktop' }], mcpServers: { click: { suiteId: 'dev', config: { command: 'old' }, brickId: 'desktop' } } } }
  const after = { ...pi, bricks: ['play', 'desktop'] }
  const save = vi.fn((_body: Changes) => ({ ...empty, suites: [{ ...after, id: 'dev', suiteType: 'feature', skills: ['./skills'] }] }))
  openPanel('suite', {
    '/api/suites': () => ({ ...empty, suites: [{ ...pi, id: 'dev', suiteType: 'feature', skills: ['./skills'] }] }),
    '/api/bricks': () => ({ ...catalog, bricks: [...catalog.bricks,
      { ...desktop, name: '播放', id: 'play', harnesses: ['pi'] }, { ...desktop, name: '画图', id: 'draw' }] }),
    '/api/suites/dev': () => !save.mock.calls.length ? before : { id: 'dev', suiteType: 'feature',
      files: { 'suite.json': { hash: 'v2', text: JSON.stringify(after) } }, composition: { ...extraResources, skills: before.composition.skills,
        mcpServers: { click: { suiteId: 'dev', config: { command: 'new' }, brickId: 'desktop' }, extra: { suiteId: 'dev', config: {}, brickId: 'play' } } } },
  }, save)
  fireEvent.click(await screen.findByRole('button', { name: '窗口 · dev' }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Suite' }))
  fireEvent.click(button('MCP'))
  const refs = region('Brick 引用')
  expect(await refs.findByRole('button', { name: '添加 Brick play' })).toBeVisible()
  expect(button('添加 Brick desktop')).toBeEnabled()
  expect(refs.queryByRole('button', { name: '添加 Brick debug' })).toBeNull()
  expect(button('添加 Brick draw')).toBeVisible()
  fireEvent.change(refs.getByRole('searchbox'), { target: { value: '播放' } })
  expect(refs.queryByRole('button', { name: '添加 Brick draw' })).toBeNull()
  fireEvent.click(button('添加 Brick play'))
  fireEvent.click(button('上移 Brick play'))
  expect(refs.getByRole('list')).toHaveTextContent(/play.*desktop/)
  expect(refs.getByText(/保存后更新资源/)).toBeVisible()
  expect(region('MCP').getByText(/"old"/)).toBeVisible()
  expect(region('MCP').queryByText('play')).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'mcp.json' })).toHaveValue('')
  fireEvent.click(button('保存 Suite'))
  expect(await screen.findByText(/"new"/)).toBeVisible()
  expect(region('MCP').getByText('play')).toBeVisible()
  expect(region('MCP').queryByRole('button', { name: '查看原文' })).toBeNull()
  expect(region('MCP').queryByRole('button', { name: '复制' })).toBeNull()
  expect(save).toHaveBeenCalledWith({ id: 'dev', files: { 'suite.json': { text: expect.any(String), hash: 'v1' } } })
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual(after)
})

it('repairs missing, damaged and incompatible references without claiming a partial composition', async () => {
  const brickError = 'Suite dev 引用的 Brick missing 不存在。'
  const bad = { ...owned, bricks: ['missing', 'broken', 'pi-only'] }
  const save = vi.fn((_body: Changes) => ({ ...empty, suites: [{ ...suite, bricks: ['desktop'] }] }))
  openPanel('suite', {
    '/api/suites': () => ({ ...empty, errors: [{ id: 'dev', message: brickError }] }),
    '/api/bricks': () => ({ ...catalog, bricks: [...catalog.bricks, { ...desktop, id: 'pi-only', harnesses: ['pi'] }] }),
    '/api/suites/dev': () => !save.mock.calls.length ? { id: 'dev', suiteType: 'feature', brickError,
      files: { 'suite.json': { hash: 'v0', text: JSON.stringify(bad) } } } : { id: 'dev', suiteType: 'feature',
      files: { 'suite.json': { hash: 'v1', text: JSON.stringify({ ...owned, bricks: ['desktop'] }) } },
      composition: { ...extraResources, skills: [composition.skills[0], composition.skills[2]], mcpServers: {} } },
  }, save)
  fireEvent.click(await screen.findByText(/配置错误/))
  fireEvent.click(button('修复 dev'))
  const form = within(await screen.findByRole('form', { name: 'Suite 编辑' }))
  expect(form.getByRole('alert')).toHaveTextContent(brickError)
  expect(form.queryByRole('textbox', { name: 'suite.json' })).toBeNull()
  for (const kind of ['Skills', 'Extensions', 'MCP', 'LSP', 'DAP']) {
    expect(button(kind)).toHaveAccessibleDescription('组合失败')
  }
  const refs = region('Brick 引用')
  await refs.findByRole('button', { name: '添加 Brick desktop' })
  const items = refs.getAllByRole('listitem')
  expect(items[0]).toHaveTextContent(/missing.*不存在/)
  expect(items[1]).toHaveTextContent(/broken.*无法解析 brick.json/)
  expect(items[2]).toHaveTextContent(/pi-only.*不适用于 OMP/)
  for (const id of bad.bricks) fireEvent.click(button('移除 Brick ' + id))
  fireEvent.click(button('添加 Brick desktop'))
  fireEvent.click(button('保存 Suite'))
  expect(await screen.findByRole('button', { name: '编辑 Suite' })).toBeVisible()
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual({ ...owned, bricks: ['desktop'] })
  expect(button('Skills')).toHaveAccessibleDescription('2 个来源')
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each([
  {},
  { composition: { ...composition, skills: [{ suiteId: 'dev', path: './skills', brickId: 7 }] } },
  { composition: { ...composition, mcpServers: { click: { suiteId: 'dev', config: [] } } } },
  { composition: { ...composition, extensions: ['incomplete'] } },
  { composition: { ...composition, prompts: undefined } },
  { composition: { ...composition, lspServers: { rust: { suiteId: 'dev', config: {}, brickId: '' } } } },
  { composition: { ...composition, dapAdapters: { debug: { command: 'missing-wrapper' } } } },
  { composition: { ...composition, skills: [{ path: './skills' }] } },
  { effectiveComposition: { ...composition, extensions: [{ suiteId: 'omp-system', path: './bad', condition: 1 }] }, composition },
])('does not present a missing or malformed composition as the saved Suite: %j', async response => {
  openPanel('suite', { ...routes, '/api/suites/dev': () => ({ id: 'dev', suiteType: 'feature', files, ...response }) })
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/组合结果无效/)
  expect(screen.queryByRole('button', { name: 'Skills' })).toBeNull()
  expect(screen.queryByRole('button', { name: '编辑 Suite' })).toBeNull()
})

it('treats reordering alone as a change and keeps the saved order after cancel and rename', async () => {
  const save = vi.fn((_body: Changes) => ({ ...list, suites: [{ ...suite, name: '新名称' }] }))
  const renamed = { ...owned, name: '新名称' }
  vi.stubGlobal('confirm', () => true)
  openPanel('suite', { ...routes, '/api/suites/dev': () => save.mock.calls.length ? {
    id: 'dev', suiteType: 'feature', files: { 'suite.json': { text: JSON.stringify(renamed), hash: 'v2' } }, composition,
  } : routes['/api/suites/dev']() }, save)
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Suite' }))
  fireEvent.click(button('下移 Brick desktop'))
  expect(button('保存 Suite')).toBeEnabled()
  expect(region('Brick 引用').getByRole('list')).toHaveTextContent(/debug.*desktop/)
  fireEvent.click(button('取消编辑'))
  expect(region('Brick 引用').getByRole('list')).toHaveTextContent(/desktop.*debug/)
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(button('编辑 Suite'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Suite 名称' }), { target: { value: '新名称' } })
  fireEvent.click(button('保存 Suite'))
  expect(await screen.findByRole('heading', { name: '新名称' })).toBeVisible()
  expect(save).toHaveBeenCalledWith({ id: 'dev', files: { 'suite.json': { hash: 'v1', text: expect.any(String) } } })
  expect(JSON.parse(save.mock.calls[0][0].files['suite.json'].text)).toEqual(renamed)
})

it('deletes only the Suite MCP file and shows the newly exposed Brick service after rereading', async () => {
  const save = vi.fn((_body: Changes) => list)
  const raw = { text: '{"mcpServers":{"click":{"command":"override"}}}', hash: 'v4' }
  openPanel('suite', { ...routes, '/api/suites/dev': () => save.mock.calls.length ? routes['/api/suites/dev']() : {
    id: 'dev', suiteType: 'feature', files: { ...files, 'mcp.json': raw },
    composition: { ...composition, mcpServers: { click: { suiteId: 'dev', config: { command: 'override' } } } },
  } }, save)
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev · MCP' }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Suite' }))
  fireEvent.click(button('删除 mcp.json'))
  expect(region('MCP').queryByText('debug')).toBeNull()
  fireEvent.click(button('保存 Suite'))
  expect(await screen.findByText(/debug-click/)).toBeVisible()
  expect(region('MCP').getByText('debug')).toBeVisible()
  expect(save).toHaveBeenCalledWith({ id: 'dev', files: { 'mcp.json': { hash: 'v4', text: '' } } })
})

it('uses the current composition if the Brick was restored before opening repair', async () => {
  openPanel('suite', { ...routes, '/api/suites': () => ({ ...empty, errors: [{ id: 'dev', message: 'Brick desktop 不存在。' }] }) })
  fireEvent.click(await screen.findByText(/配置错误/))
  fireEvent.click(button('修复 dev'))
  await screen.findByRole('form', { name: 'Suite 编辑' })
  expect(button('Skills')).toHaveAccessibleDescription('3 个来源')
  expect(button('MCP')).toHaveTextContent('debug')
  expect(screen.queryByRole('region', { name: '原文修复' })).toBeNull()
  expect(screen.queryByText(/不存在/)).toBeNull()
})

const writer = {
  ...resources, id: 'writer', name: '写作', brickType: 'feature', harnesses: ['pi'], sources: [], suites: [], prompts: ['templates/outline.md'],
}

it('groups Brick cards by ownership then exclusive host scope, sorting by name within each scope', async () => {
  const builtin = { ...resources, brickType: 'builtin', sources: [], suites: [], extensions: ['entry.mjs'] }
  const bricks = [
    { ...builtin, id: 'native', name: 'native', harnesses: ['pi'] },
    { ...writer, id: 'a', name: 'Zulu' },
    { ...builtin, id: 'shell', name: 'Shell', harnesses: ['omp'] },
    ...catalog.bricks,
    { ...builtin, id: 'cost', name: 'Cost', harnesses: ['omp', 'pi'] },
    { ...writer, id: 'z', name: 'Alpha' },
  ]
  openPanel('brick', { '/api/bricks': () => ({ ...catalog, bricks }) })
  const panel = region('Brick 清单')
  const groups = await panel.findAllByRole('region', { name: /^(定义错误|Feature|Builtin)$/ })
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['定义错误', 'Feature', 'Builtin'])
  expect(groups[0]).toHaveTextContent(/broken.*无法解析 brick.json.*dev-omp/)
  expect(panel.queryByRole('button', { name: /broken/ })).toBeNull()
  expect(panel.queryByRole('region', { name: 'Brick 详情' })).toBeNull()
  expect(panel.queryByRole('group', { name: '按宿主筛选' })).toBeNull()
  expect(panel.queryByRole('tab')).toBeNull()
  for (const [group, count, names] of [
    ['Feature', 4, ['桌面 · desktop', '调试 · debug', 'Alpha · z', 'Zulu · a']],
    ['Builtin', 3, ['Cost · cost', 'Shell · shell', 'native · native']],
  ] as const) {
    const cards = region(group)
    expect(cards.getByRole('heading', { name: new RegExp('^' + group) })).toHaveTextContent(String(count))
    const headings = cards.getAllByRole('heading', { name: /^(通用|OMP|Pi)/ })
    expect(headings).toHaveLength(3)
    expect(headings[0]).toHaveTextContent(/通用\D*1/)
    expect(headings[1]).toHaveTextContent(/OMP\D*1/)
    expect(headings[2]).toHaveTextContent(group === 'Feature' ? /Pi\D*2/ : /Pi\D*1/)
    expect(cards.getAllByRole('button').map(card => card.getAttribute('aria-label'))).toEqual(names)
  }
  const card = button('桌面 · desktop')
  for (const text of ['桌面', 'desktop', '操作窗口', 'Skills', 'MCP', '检查项有误']) expect(card).toHaveTextContent(text)
  expect(card).toHaveTextContent(/引用\s*0/)
  expect(card).not.toHaveTextContent(/Extensions|LSP|DAP|Prompts|Skills\s*\d|MCP\s*\d/)
  const debug = button('调试 · debug')
  for (const text of ['Extensions', 'LSP', 'DAP', '已知检查项通过']) expect(debug).toHaveTextContent(text)
  expect(debug).toHaveTextContent(/引用\s*1/)
  expect(button('Alpha · z')).toHaveTextContent('Prompts')
  expect(button('native · native').textContent?.match(/native/g)).toHaveLength(1)
  fireEvent.change(panel.getByRole('searchbox'), { target: { value: 'DEV-OMP' } })
  expect(panel.queryByRole('region', { name: 'Builtin' })).toBeNull()
  expect(region('Feature').queryByRole('heading', { name: /^(通用|Pi)/ })).toBeNull()
  expect(region('Feature').getByRole('button')).toHaveAccessibleName('调试 · debug')
})

it('shares Brick search with the workspace, replaces filtered selections and clears only the host scope on return', async () => {
  openPanel('brick', { '/api/bricks': () => ({ errors: [], bricks: [writer, ...catalog.bricks] }) })
  const search = () => screen.getByRole('searchbox', { name: '搜索 Brick' })
  const filter = (name: string) => within(screen.getByRole('group', { name: '按宿主筛选' })).getByRole('button', { name })
  await screen.findByRole('button', { name: '写作 · writer' })
  fireEvent.change(search(), { target: { value: '窗口' } })
  fireEvent.click(button('桌面 · desktop'))
  expect(search()).toHaveValue('窗口')
  fireEvent.change(search(), { target: { value: '' } })
  for (const [host, card, title] of [
    ['OMP', '调试 · debug', '调试'], ['Pi', '写作 · writer', '写作'], ['通用', '桌面 · desktop', '桌面'],
  ]) {
    fireEvent.click(filter(host))
    expect(filter(host)).toHaveAttribute('aria-pressed', 'true')
    expect(region('Brick 切换').getAllByRole('button', { name: / · / }).map(row => row.getAttribute('aria-label'))).toEqual([card])
    expect(region('Brick 详情').getByRole('heading', { name: title })).toBeVisible()
  }
  fireEvent.change(search(), { target: { value: 'outline.md' } })
  expect(screen.queryByRole('region', { name: 'Brick 详情' })).toBeNull()
  expect(screen.getAllByText('没有匹配的 Brick。')[0]).toBeVisible()
  fireEvent.click(filter('Pi'))
  const detail = region('Brick 详情')
  expect(detail.getByText('templates/outline.md')).toBeVisible()
  expect(detail.queryByText(/未填写|未声明|^描述$|^来源$/)).toBeNull()
  expect(detail.queryByRole('heading', { name: /Skills|Extensions|MCP|LSP|DAP/ })).toBeNull()
  fireEvent.click(button('返回 Brick 清单'))
  expect(search()).toHaveValue('outline.md')
  expect(screen.queryByRole('group', { name: '按宿主筛选' })).toBeNull()
  expect(screen.queryByRole('button', { name: '桌面 · desktop' })).toBeNull()
  fireEvent.change(search(), { target: { value: '' } })
  fireEvent.click(button('桌面 · desktop'))
  expect(filter('全部')).toHaveAttribute('aria-pressed', 'true')
  expect(button('调试 · debug')).toBeVisible()
})

it('searches declared paths and native names and refreshes the open Brick catalog on explicit reload', async () => {
  const reload = vi.fn(() => empty)
  openPanel('brick', {
    '/api/bricks': () => ({ ...catalog, bricks: [...catalog.bricks, {
      ...writer,
      extensions: [reload.mock.calls.length ? 'writer/v2.ts' : 'writer/v1.ts'],
    }] }),
    '/api/suite-definitions/reload': reload,
  })
  fireEvent.click(await screen.findByRole('button', { name: '桌面 · desktop' }))
  const search = screen.getByRole('searchbox', { name: '搜索 Brick' })
  for (const value of ['debugger.ts', 'RustAnalyzer', 'CodeLLDB']) {
    fireEvent.change(search, { target: { value } })
    expect(button('调试 · debug')).toBeVisible()
    expect(screen.queryByRole('button', { name: '桌面 · desktop' })).toBeNull()
    const detail = region('Brick 详情')
    expect(detail.getByText('tools/debugger.ts')).toBeVisible()
    expect(detail.getByText(/rustAnalyzer/)).toHaveTextContent('rust-analyzer')
    expect(detail.getByText(/codeLLDB/)).toHaveTextContent('codelldb')
  }
  fireEvent.change(search, { target: { value: 'outline.md' } })
  expect(region('Brick 详情').getByText('templates/outline.md')).toBeVisible()
  expect(region('Brick 详情').getByText('writer/v1.ts')).toBeVisible()
  expect(reload).not.toHaveBeenCalled()
  fireEvent.click(button('重新加载定义'))
  expect(await screen.findByText('writer/v2.ts')).toBeVisible()
  expect(screen.queryByText('writer/v1.ts')).toBeNull()
  expect(fetch).toHaveBeenCalledWith('/api/suite-definitions/reload', expect.objectContaining({ method: 'POST', body: '{}' }))
})

it('preserves a conflicted draft on cancel and reload failure, then replaces it with the new saved snapshot', async () => {
  const reload = vi.fn().mockReturnValueOnce(Response.json({ message: '目录读取失败' }, { status: 500 })).mockReturnValue(list)
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
  vi.stubGlobal('confirm', confirm)
  openPanel('suite', { ...routes,
    '/api/suite-definitions/reload': reload,
    '/api/suites/dev': () => reload.mock.calls.length ? {
      id: 'dev', suiteType: 'feature', files: { 'suite.json': { hash: 'v2', text: JSON.stringify({ ...owned, name: '外部版本' }) } }, composition,
    } : routes['/api/suites/dev'](),
  }, () => Response.json({ code: 'suite-conflict', message: '版本冲突' }, { status: 409 }))
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  fireEvent.click(await screen.findByRole('button', { name: '编辑 Suite' }))
  const name = screen.getByRole('textbox', { name: 'Suite 名称' })
  fireEvent.change(name, { target: { value: '我的草稿' } })
  fireEvent.click(button('保存 Suite'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/草稿已保留.*重新加载定义/)
  fireEvent.click(button('重新加载定义'))
  expect(reload).not.toHaveBeenCalled()
  expect(name).toHaveValue('我的草稿')
  fireEvent.click(button('重新加载定义'))
  expect(await screen.findByRole('alert')).toHaveTextContent('目录读取失败')
  expect(name).toHaveValue('我的草稿')
  fireEvent.click(button('重新加载定义'))
  expect(await screen.findByRole('heading', { name: '外部版本' })).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Suite 名称' })).toBeNull()
})

it('shows a declaration failure on the referenced Brick without treating the Suite as broken', async () => {
  openPanel('suite', routes)
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  fireEvent.click(await screen.findByRole('button', { name: '查看 Brick desktop 详情' }))
  const detail = region('Brick 详情')
  expect(await detail.findByText('desktop/setup.toml 无法解析')).toBeVisible()
  expect(detail.getByText(/所需依赖/)).toHaveTextContent('features.python')
  expect(detail.getByText('操作窗口')).toBeVisible()
  fireEvent.click(button('关闭'))
  expect(button('编辑 Suite')).toBeEnabled()
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
})

it('keeps declared resources available when setup files cannot be read and clears the error on selection', async () => {
  openPanel('brick', { '/api/bricks/desktop/setup': () => Response.json({ message: 'setup.md 读取失败' }, { status: 400 }) })
  fireEvent.click(await screen.findByRole('button', { name: '桌面 · desktop' }))
  const detail = region('Brick 详情')
  expect(await detail.findByRole('alert')).toHaveTextContent('setup.md 读取失败')
  expect(detail.getByText('./skills')).toBeVisible()
  expect(detail.getByRole('button', { name: '检查资源入口' })).toBeEnabled()
  fireEvent.click(button('调试 · debug'))
  expect(region('Brick 详情').queryByRole('alert')).toBeNull()
})

it('keeps the raw Brick on preview failure and drops resolved paths after a definition reload', async () => {
  const reload = vi.fn(() => empty)
  const preview = vi.fn().mockReturnValueOnce(Response.json({ message: '解析请求失败' }, { status: 500 }))
    .mockReturnValue({ ...resources, skills: ['D:/tools/skills', 'D:/tools/skills', '${cwd}/skills'],
      issues: [{ resource: 'skills', index: 2, deferred: true, message: '发起时确定' }] })
  openPanel('brick', {
    '/api/bricks': () => ({ errors: [], bricks: [{ ...desktop, mcpServers: {},
      skills: reload.mock.calls.length ? ['new/skills'] : ['./skills', 'skills', '${cwd}/skills'] }] }),
    '/api/bricks/desktop/resolved': preview,
    '/api/suite-definitions/reload': reload,
  })
  fireEvent.click(await screen.findByRole('button', { name: '桌面 · desktop' }))
  fireEvent.click(button('显示解析值'))
  expect(await screen.findByRole('alert')).toHaveTextContent('解析请求失败')
  expect(region('Brick 详情').getByText('./skills')).toBeVisible()
  fireEvent.click(button('显示解析值'))
  expect(await screen.findByText('发起时确定')).toBeVisible()
  expect(screen.getAllByText('D:/tools/skills')).toHaveLength(2)
  expect(screen.getByText('${cwd}/skills')).toBeVisible()
  fireEvent.click(button('重新加载定义'))
  expect(await screen.findByText('new/skills')).toBeVisible()
  expect(button('显示解析值')).toBeEnabled()
  expect(screen.queryByText('发起时确定')).toBeNull()
})

it('keeps resource checks separate from Config and clears feedback when selecting another Brick', async () => {
  openPanel('brick', { '/api/bricks/desktop/check': () => ({ warnings: ['找不到窗口扩展'] }) })
  fireEvent.click(await screen.findByRole('button', { name: '桌面 · desktop' }))
  fireEvent.click(button('检查资源入口'))
  expect(await screen.findByText('找不到窗口扩展')).toBeVisible()
  expect(region('Brick 详情').getByText('检查项有误')).toBeVisible()
  fireEvent.click(button('调试 · debug'))
  expect(region('Brick 详情').getByText('已知检查项通过')).toBeVisible()
  expect(screen.queryByText('找不到窗口扩展')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url))
    .toEqual(['/api/bricks/desktop/check'])
})

it('keeps Brick details accessible without exposing forbidden Config results', async () => {
  openPanel('suite', { ...routes, '/api/config/environment': () => Response.json(environment, { status: 403 }) })
  fireEvent.click(await screen.findByRole('button', { name: '开发 · dev' }))
  fireEvent.click(await screen.findByRole('button', { name: '查看 Brick desktop 详情' }))
  const detail = region('Brick 详情')
  expect(await detail.findByText('仅服务所在机器可查看')).toBeVisible()
  expect(detail.getByText('操作窗口')).toBeVisible()
  expect(screen.queryByText(/desktop\/setup.toml/)).toBeNull()
  expect(screen.queryByText('已知检查项通过')).toBeNull()
})

it('browses unreferenced and broken Bricks independently of the Suite list and shows only declared users', async () => {
  const { rerender } = openPanel('brick')
  expect(await screen.findByRole('region', { name: '定义错误' })).toHaveTextContent(/broken.*无法解析 brick.json/)
  fireEvent.click(button('调试 · debug'))
  expect(region('Brick 详情').getByText('dev-omp')).toBeVisible()
  expect(region('Brick 详情').getByText(/Feature Brick/)).toBeVisible()
  expect(region('Brick 详情').queryByText(/未填写|^来源$/)).toBeNull()
  expect(region('Brick 详情').queryByRole('link')).toBeNull()
  const search = screen.getByRole('searchbox', { name: '搜索 Brick' })
  for (const value of ['窗口', 'example.org/project', 'WINDOW-FORK', '/capture']) {
    fireEvent.change(search, { target: { value } })
    expect(button('桌面 · desktop')).toBeVisible()
    expect(screen.queryByRole('button', { name: '调试 · debug' })).toBeNull()
  }
  fireEvent.click(button('桌面 · desktop'))
  const detail = region('Brick 详情')
  for (const text of ['桌面', 'desktop', '操作窗口', 'https://example.org/project', 'Pi、OMP', './skills', '暂无 Suite 引用。']) {
    expect(detail.getByText(text)).toBeVisible()
  }
  expect(detail.getByText(/environment.example.python/)).toHaveTextContent('"click"')
  expect(detail.getByText(/Pi 会递归查找技能/)).toHaveTextContent('OMP 只检查指定目录和直接子目录。')
  const links = detail.getAllByRole('link')
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    'https://example.org/project', 'https://example.org/window-fork', 'http://example.org/capture',
  ])
  expect(links[0]).toHaveAccessibleName('原始仓库 https://example.org/project')
  expect(links[1]).toHaveAccessibleName('二次开发 https://example.org/window-fork')
  expect(links[2]).toHaveAccessibleName('原始仓库 http://example.org/capture')
  expect(detail.queryByRole('button', { name: '配置说明' })).toBeNull()
  expect(detail.queryByRole('tab')).toBeNull()
  expect(detail.getByRole('button', { name: '检查资源入口' })).toBeEnabled()
  expect(detail.queryByRole('button', { name: /保存|编辑|删除/ })).toBeNull()
  expect(detail.queryByRole('textbox')).toBeNull()
  rerender(<SuitesPanel active="suite" />)
  expect(await screen.findByRole('button', { name: '创建 Suite' })).toBeVisible()
})
