/**
 * 真实浏览器验收的支撑设施：启动隔离的真实 pi-argonauts 进程。
 *
 * 每个测试使用独立临时目录与 Task 存储文件；页面、公开 HTTP 接口与进程重启都来自交付二进制，
 * 不经过任何前端 mock。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import { createServer, type RequestListener } from 'node:http'
import { randomInt } from 'node:crypto'
import { launchReceiver } from './launchReceiver'
import { fetchApi, forgetLogin, signIn } from './auth'
import type { HistoryFixture } from './history'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const targetDirectory = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(repoRoot, 'backend', 'target')
const binary = path.join(targetDirectory, 'debug', 'pi-argonauts.exe')
const herdrFixtureBinary = path.join(targetDirectory, 'debug', 'herdr-fixture.exe')
const localConfigName = 'config.toml'

export function testWorkflowModule(): string {
  const file = path.join(repoRoot, 'lib/extensions/durable-workflow.mjs')
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`缺少测试工作流模块 ${file}，请在项目根目录运行 npm --prefix extensions run build`)
  }
  return file
}

export type TaskView = {
  id: string
  name: string
  harness: string
  taskType: string
  model: string
  thinking: string
  skill: string | null
  prompt: string
  suite?: string | null
}

/** 受控 Herdr 副本的初始数据；它只在自动浏览器验收中使用。 */
export type HerdrFixtureSetup = {
  workspaceName?: string
  workspaces?: unknown[]
  behavior?: Record<string, unknown>
}

export type StartServerOptions = {
  /** Existing record-only PowerOff shell; required for tests sending shutdown commands. */
  safeShutdown?: boolean
  nativeWorkflow?: boolean
  /** Install the two shipped CSS examples beside this server's task options. */
  taskBackgrounds?: boolean
  /** Keep the real process cwd separate from its configuration file. */
  separateCwd?: boolean
  /** Start without a local file. Append these declarations to the isolated fixture roots. */
  firstRunSetup?: string
  nodePath?: string
  herdr?: HerdrFixtureSetup
  history?: HistoryFixture[]
}

export type E2EServer = {
  baseURL: string
  storageFile: string
  dataDirectory: string
  metadataFile: string
  configPath: string
  localConfigPath: string
  cwd: string
  /** Actual delivered backend stdout/stderr; diagnostic observation only. */
  diagnostics: () => string
  getTasks: () => Promise<{ tasks: TaskView[]; options: unknown }>
  /** 受控 Herdr 自己写下的外部调用记录。 */
  herdrCalls: () => Record<string, unknown>[]
  /** 受控 Herdr 自己写下的新建 Tab 记录。 */
  herdrTabs: () => Record<string, unknown>[]
  setHerdrBehavior: (behavior: Record<string, unknown>) => void
  stop: () => Promise<void>
  restart: () => Promise<void>
  cleanup: () => Promise<void>
}

export function installShippedSuite(server: E2EServer, id: string) {
  const metadata = path.join(path.dirname(server.configPath), 'meta-data')
  const copy = (folder: string, name: string) => {
    fs.cpSync(path.join(repoRoot, 'meta-data', folder, name), path.join(metadata, folder, name), { recursive: true })
  }
  copy('suites', id)
  const suite = JSON.parse(fs.readFileSync(path.join(metadata, 'suites', id, 'suite.json'), 'utf8'))
  for (const brick of suite.bricks ?? []) copy('bricks', brick)
}

export function writeBrick(server: Pick<E2EServer, 'configPath'>, id: string, definition: object = {}) {
  const directory = path.join(path.dirname(server.configPath), 'meta-data', 'bricks', id)
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'brick.json'), JSON.stringify({ name: id, harnesses: ['omp', 'pi'], ...definition }))
  return directory
}

export function writeSuite(server: E2EServer, suite: {
  id: string; name: string; harness: 'omp' | 'pi'; skills?: string[]; extensions?: string[]; bricks?: string[]
}) {
  const { id, name, harness, skills = [], extensions = [], bricks } = suite
  const directory = path.join(path.dirname(server.configPath), 'meta-data', 'suites', id)
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'suite.json'), JSON.stringify({
    name, harness, skills, extensions, bricks, ...(harness === 'pi' ? { prompts: [], codemode: 'on' } : {}),
  }))
  return directory
}

export type AgentConnection = { agentId: string; token: string }

export function fixtureAgentConnection(server: E2EServer, select: { sessionId: string } | { agentId: string }): AgentConnection {
  const receipts = readHerdrRecords(path.join(path.dirname(server.configPath), 'herdr', 'agent-registrations.jsonl'))
  const match = receipts.findLast(row => 'agentId' in select ? row.agentId === select.agentId : row.sessionId === select.sessionId)
  if (typeof match?.agentId !== 'string' || typeof match.token !== 'string') {
    throw new Error(`No trusted registration for ${JSON.stringify(select)}`)
  }
  return { agentId: match.agentId, token: match.token }
}

export function fixtureAgentId(server: E2EServer, sessionId: string): string {
  return fixtureAgentConnection(server, { sessionId }).agentId
}

export function postWorkflowFixture(server: E2EServer, route: string, data: object): Promise<Response> {
  if (route.startsWith('/api/workflow/node/')) {
    if (!('agentId' in data) || typeof data.agentId !== 'string') throw new Error(`Missing Agent actor for ${route}`)
    return postAsAgent(server, route, fixtureAgentConnection(server, { agentId: data.agentId }), data)
  }
  return fetchApi(`${server.baseURL}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
}

export function postAsAgent(server: E2EServer, route: string, { agentId, token }: AgentConnection, data: object): Promise<Response> {
  return fetch(`${server.baseURL}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-argo-agent-id': agentId, authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...data, agentId }),
  })
}

export async function confirmAgentAdmission(server: E2EServer, connection: AgentConnection): Promise<void> {
  const response = await postAsAgent(server, '/api/sessions/events', connection, { kind: 'heartbeat' })
  if (!response.ok) throw new Error(`Agent admission heartbeat rejected: ${response.status} ${await response.text()}`)
}

export async function retireAgent(server: E2EServer, connection: AgentConnection): Promise<void> {
  const response = await postAsAgent(server, '/api/sessions/events', connection, { kind: 'unregister' })
  if (!response.ok) throw new Error(`Agent unregister rejected: ${response.status} ${await response.text()}`)
}

export async function registerAgent(server: E2EServer, sessionId: string, data: object): Promise<AgentConnection> {
  const directory = path.join(path.dirname(server.configPath), 'herdr')
  const controlled = 'launch' in data && !('inputPort' in data) && fs.existsSync(path.join(directory, 'input_port.txt'))
  if (controlled) data = { ...data, inputPort: Number(fs.readFileSync(path.join(directory, 'input_port.txt'), 'utf8')) }
  const response = await fetch(`${server.baseURL}/api/sessions/events`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'register', sessionId, data: { forkSources: [{ kind: 'root', sessionId }], ...data } }),
  })
  if (!response.ok) throw new Error(`Agent registration rejected: ${response.status} ${await response.text()}`)
  const { agentId, token } = await response.json()
  if (typeof agentId !== 'string' || typeof token !== 'string') throw new Error('Missing registration credentials')
  if (controlled) fs.appendFileSync(path.join(directory, 'agent-registrations.jsonl'), JSON.stringify({ sessionId, agentId, token }) + '\n', { mode: 0o600 })
  return { agentId, token }
}

/** Update scheduler fixture settings without introducing a second TOML table. */
export function configureScheduler(server: E2EServer, values: Record<string, string | number>): void {
  const lines = fs.readFileSync(server.configPath, 'utf8').split('\n')
  const start = lines.findIndex(line => line.trim() === '[scheduler]')
  if (start < 0) throw new Error('Missing scheduler fixture configuration')
  let end = start + 1
  while (end < lines.length && !lines[end].trim().startsWith('[')) end++
  for (const [key, value] of Object.entries(values)) {
    const setting = `${key} = ${typeof value === 'number' ? value : `'${value}'`}`
    const index = lines.findIndex((line, index) => index > start && index < end && line.split('=')[0].trim() === key)
    if (index >= 0) lines[index] = setting
    else lines.splice(end++, 0, setting)
  }
  fs.writeFileSync(server.configPath, lines.join('\n'))
}

const localHost = '127.0.0.1'

// Windows may allocate port 0 inside Fetch/Chrome's forbidden service-port range
// (for example 6566 or 6667). Probe the unrestricted dynamic range instead.
async function browserListenPort(): Promise<number> {
  for (let attempt = 0; attempt < 32; attempt++) {
    const port = randomInt(49152, 65536)
    const server = net.createServer()
    const { promise, resolve, reject } = Promise.withResolvers<boolean>()
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false)
      else reject(error)
    })
    server.listen(port, localHost, () => server.close(error => error ? reject(error) : resolve(true)))
    if (await promise) return port
  }
  throw new Error('无法为浏览器夹具分配安全的动态端口')
}

export type LoopbackServer = { baseURL: string; close: () => Promise<void> }

/** A controlled HTTP dependency for browser scenarios, never exposed off-machine. */
export async function startLoopbackHttpServer(listener: RequestListener): Promise<LoopbackServer> {
  const port = await browserListenPort()
  const server = createServer(listener)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, localHost, () => resolve())
  })
  const address = server.address() as net.AddressInfo
  return {
    baseURL: `http://${address.address}:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      forgetLogin(`http://${localHost}:${port}`)
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
}

function writeConfig(
  directory: string,
  storage: string,
  herdr: { workspaceName: string; executable?: string },
  port: number,
  cwd: string,
): string {
  const configPath = path.join(directory, 'pi-argonauts.toml')
  const command = herdr.executable ?? 'unused-herdr.exe'
  const herdrLines = [
    '[core.agent_host]',
    "active = 'tui'",
    `implementations.tui.entry = '${path.join(repoRoot, 'agent-host', 'herdr-tui', 'index.mts')}'`,
    `implementations.tui.config = { workspace_name = '${herdr.workspaceName}', executable = '${command}' }`,
    `implementations.app.entry = '${path.join(repoRoot, 'agent-host', 'herdr-app', 'index.mts')}'`,
    `implementations.app.config = { workspace_name = '${herdr.workspaceName}', app_executable = '${command}', core_executable = '${command}' }`,
  ]
  fs.writeFileSync(
    configPath,
    [
      `core.server.port = ${port}`,
      `local_file = '${localConfigName}'`,
      `static_directory = '${path.join(repoRoot, 'backend', 'static')}'`,
      '',
      '[scheduler]',
      `map_directory = '${path.join(cwd, 'meta-data', 'workflow-maps')}'`,
      `behavior_directory = '${path.join(cwd, 'meta-data', 'behaviors')}'`,
      `run_instructions = '${path.join(repoRoot, 'docs', 'workflow-runtime.md')}'`,
      '',
      ...herdrLines,
      '',
      '[tasks]',
      `storage_file = '${storage}'`,
      `metadata_file = '${path.join(directory, 'task-options.toml')}'`,
      '',
    ].join('\n'),
    'utf8',
  )
  return configPath
}

/** 读取受控 Herdr 的 JSONL 记录；文件尚不存在时返回空列表。 */
function readHerdrRecords(file: string): Record<string, unknown>[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

async function waitForEndpoint(url: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      const response = await fetchApi(url)
      if (response.ok) return
    } catch {
      // 进程尚未开始监听。
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`pi-argonauts 没有在 20 秒内开始提供接口：${url}`)
}

type ServerProcess = {
  child: ChildProcess
  port: number
  diagnostics: () => string
  listening: Promise<string>
}

function startProcess(configPath: string, executable: string, cwd: string): ServerProcess {
  const child = spawn(executable, ['--config', configPath], {
    cwd,
    // The copied fixture must never inherit a developer's external data root.
    env: {
      ...process.env,
      PI_ARGONAUTS_API_TOKEN: undefined,
      ...Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'OMP_CODING_AGENT_DIR', 'PI_CODING_AGENT_DIR'].map(key => [key, path.join(path.dirname(configPath), 'environment', key)])),
      HERDR_FIXTURE_DIR: path.join(path.dirname(configPath), 'herdr'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const log: string[] = []
  let port = 0
  let login: RegExpMatchArray | null = null
  const listening = Promise.withResolvers<string>()
  let settled = false
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    listening.reject(new Error(`pi-argonauts 没有在 30 秒内打印监听端口：\n${log.join('')}`))
  }, 30_000)

  const reader = readline.createInterface({ input: child.stdout })
  reader.on('line', (line) => {
    if (line.includes('#login=')) {
      if (!settled && line.startsWith('[pi-argonauts] Sign in ')) {
        login = line.match(/http:\/\/127\.0\.0\.1:(\d+)\/#login=(\S+)$/)
      }
      return
    }
    log.push(`${line}\n`)
    const match = line.match(/(?:Listening on |监听：)http:\/\/127\.0\.0\.1:(\d+)\//)
    if (!match || settled) return
    settled = true
    clearTimeout(timer)
    if (!login || login[1] !== match[1]) {
      listening.reject(new Error('Missing login link for the listening port'))
      return
    }
    port = Number(match[1])
    listening.resolve(login[2])
    login = null
  })
  child.stderr.on('data', (chunk: Buffer) => {
    log.push(chunk.toString('utf8'))
  })
  child.on('error', (error) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    listening.reject(error)
  })
  child.on('exit', (code) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    listening.reject(new Error(`pi-argonauts 提前退出（code ${code}）：\n${log.join('')}`))
  })
  return { child, get port() { return port }, diagnostics: () => log.join(''), listening: listening.promise }
}

export async function startServer(options: StartServerOptions = {}): Promise<E2EServer> {
  const executable = options.safeShutdown
    ? path.join(targetDirectory, 'debug', 'examples', 'safe_shutdown_shell.exe')
    : binary
  if (!fs.existsSync(executable)) {
    throw new Error(
      `缺少验收二进制 ${executable}；请先在 backend 目录执行 cargo build --bins --example safe_shutdown_shell。`,
    )
  }
  if (!fs.existsSync(path.join(repoRoot, 'backend', 'static', 'index.html'))) {
    throw new Error('缺少打包页面；请先在 frontend 目录执行 npm run build。')
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-argonauts browser '))
  const storageFile = path.join(directory, 'tasks.json')
  const metadataFile = path.join(directory, 'task-options.toml')
  const herdrDirectory = path.join(directory, 'herdr')
  let herdrExecutable: string | undefined
  let receiver: LoopbackServer | undefined
  let running: ServerProcess | null = null

  const cwd = options.separateCwd ? path.join(directory, 'process-cwd') : directory
  try {
    fs.mkdirSync(cwd, { recursive: true })
    for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'OMP_CODING_AGENT_DIR', 'PI_CODING_AGENT_DIR']) fs.mkdirSync(path.join(directory, 'environment', key), { recursive: true })
    // Real isolated entry files: browser acceptance must not depend on a developer toolkit installation.
    const extensionDirectory = path.join(directory, 'lib', 'extensions')
    fs.mkdirSync(extensionDirectory, { recursive: true })
    const entries = ['pi-suite.mjs']
    for (const host of ['pi', 'omp']) {
      entries.push(`${host}-herdr-agent-state.ts`)
      for (const name of ['connect-argo', 'model-cost', 'node-agent', 'chief-report']) entries.push(`${host}-${name}.mjs`)
    }
    for (const relative of entries) {
      fs.writeFileSync(path.join(extensionDirectory, relative),
        `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(directory, 'extension-executed'))}, ${JSON.stringify(relative)}); throw new Error('FILE CHECK MUST NOT EXECUTE')\n`)
    }
    if (options.nativeWorkflow) fs.copyFileSync(testWorkflowModule(), path.join(extensionDirectory, 'durable-workflow.mjs'))
    const localConfigPath = path.join(directory, localConfigName)
    const dataDirectory = path.join(cwd, '.data')
    const roots = `data = '${dataDirectory}'\n`
    const node = `[core.node]
required = true
[core.node.executable]
type = 'file'
entry = '${options.nodePath ?? process.execPath}'
check_params = ["--version"]
`
    const setup = options.firstRunSetup === undefined ? '' : `[core.browser.config.core.roots]\n${roots}${options.firstRunSetup}`
    fs.writeFileSync(path.join(directory, 'setup.toml'), node + setup)
    if (options.firstRunSetup === undefined) fs.writeFileSync(localConfigPath, `[core.roots]\n${roots}`)
    if (options.history) {
      const { createHistory } = await import('./history')
      createHistory(dataDirectory, options.history)
    }
    fs.copyFileSync(path.join(repoRoot, 'meta-data', 'task-options.toml'), metadataFile)
    if (options.taskBackgrounds) {
      for (const id of ['starfield', 'lights']) {
        const background = path.join('task-backgrounds', id)
        fs.cpSync(path.join(repoRoot, 'meta-data', background), path.join(directory, background), { recursive: true })
      }
    }
    if (options.herdr !== undefined) {
      if (!fs.existsSync(herdrFixtureBinary)) {
        throw new Error(
          `缺少受控 Herdr 夹具 ${herdrFixtureBinary}；请先在 backend 目录执行 cargo build。`,
        )
      }
      fs.mkdirSync(herdrDirectory, { recursive: true })
      receiver = await startLoopbackHttpServer(launchReceiver(herdrDirectory))
      fs.writeFileSync(path.join(herdrDirectory, 'input_port.txt'), new URL(receiver.baseURL).port)
      herdrExecutable = path.join(herdrDirectory, 'herdr-fixture.exe')
      fs.copyFileSync(herdrFixtureBinary, herdrExecutable)
      fs.writeFileSync(
        path.join(herdrDirectory, 'workspaces.json'),
        JSON.stringify(
          options.herdr.workspaces ?? [
            { workspace_id: 'w-other', label: 'other', focused: true, cwd: 'C:\\elsewhere\\focused' },
            { workspace_id: 'w-target', label: 'bot-playground', focused: false },
            { workspace_id: 'w-decoy', label: 'bot-playground-extra', focused: false },
          ],
        ),
        'utf8',
      )
      fs.writeFileSync(
        path.join(herdrDirectory, 'behavior.json'),
        JSON.stringify(options.herdr.behavior ?? {}),
        'utf8',
      )
    }

    const configPath = writeConfig(
      directory,
      storageFile,
      {
        workspaceName: options.herdr?.workspaceName ?? 'bot-playground',
        executable: herdrExecutable,
      },
      await browserListenPort(),
      cwd,
    )

    if (options.firstRunSetup !== undefined) {
      const brick = writeBrick({ configPath }, 'translate', { name: 'Translate' })
      fs.writeFileSync(path.join(brick, 'setup.toml'), '[features.translate.config]\nfeatures.translate.root = "/*unset*/"\n')
    }

    async function start() {
      for (let attempt = 0; ; attempt++) {
        running = startProcess(configPath, executable, cwd)
        let token: string
        try {
          token = await running.listening
        } catch (error) {
          // The probe cannot reserve its port across process creation. Only a
          // confirmed bind collision may allocate another dynamic fixture port.
          const bindCollision = /绑定监听地址失败：[\s\S]*os error (?:10048|98|48)\)/.test(running.diagnostics())
          if (!bindCollision || attempt >= 31) throw error
          const port = await browserListenPort()
          const config = fs.readFileSync(configPath, 'utf8')
          fs.writeFileSync(configPath, config.replace(/^core\.server\.port = \d+$/m, `core.server.port = ${port}`))
          continue
        }
        await signIn(server.baseURL, token)
        const endpoint = options.firstRunSetup === undefined ? '/api/tasks' : '/api/security/me'
        await waitForEndpoint(`http://${localHost}:${running.port}${endpoint}`)
        if (herdrExecutable !== undefined) {
          fs.writeFileSync(path.join(herdrDirectory, 'launch_endpoint.txt'), `${localHost}:${running.port}`, 'utf8')
        }
        return
      }
    }

    const server: E2EServer = {
      get baseURL() {
        if (running === null) throw new Error('pi-argonauts 进程未运行')
        return `http://${localHost}:${running.port}`
      },
      storageFile,
      dataDirectory,
      metadataFile,
      configPath,
      localConfigPath,
      cwd,
      diagnostics() { return running?.diagnostics() ?? '' },
      async getTasks() {
        const response = await fetchApi(`${this.baseURL}/api/tasks`)
        if (!response.ok) {
          throw new Error(`Task 列表读取失败：HTTP ${response.status}`)
        }
        return (await response.json()) as { tasks: TaskView[]; options: unknown }
      },
      herdrCalls() {
        return readHerdrRecords(path.join(herdrDirectory, 'calls.jsonl'))
      },
      herdrTabs() {
        return readHerdrRecords(path.join(herdrDirectory, 'tabs.jsonl'))
      },
      setHerdrBehavior(behavior: Record<string, unknown>) {
        fs.mkdirSync(herdrDirectory, { recursive: true })
        fs.writeFileSync(
          path.join(herdrDirectory, 'behavior.json'),
          JSON.stringify(behavior),
          'utf8',
        )
      },
      stop,
      async restart() {
        await stop()
        try { await start() }
        catch (error) {
          await cleanupAfterFailure(error)
        }
      },
      cleanup,
    }
    await start()
    return server
  } catch (error) {
    return cleanupAfterFailure(error)
  }

  async function cleanupAfterFailure(error: unknown): Promise<never> {
    try { await cleanup() }
    catch (cleanupError) {
      throw new AggregateError([error, cleanupError], '浏览器测试服务器初始化失败且资源清理失败', { cause: error })
    }
    throw error
  }

  async function stop() {
    if (!running) return
    const child = running.child
    if (running.port) forgetLogin(`http://${localHost}:${running.port}`)
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      running = null
      return
    }
    const exited = Promise.withResolvers<void>()
    child.once('exit', () => exited.resolve())
    // Give Node a full confirmation window after the termination command has
    // completed; taskkill itself can take longer than this under global load.
    let exitTimer: NodeJS.Timeout | undefined
    try {
      if (process.platform === 'win32') {
        // Independent identity queries are real child processes. Killing only
        // their parent leaves a live copied EXE holding the test directory open.
        const killed = Promise.withResolvers<number | null>()
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        killer.once('error', killed.reject)
        killer.once('exit', killed.resolve)
        const code = await killed.promise
        exitTimer = setTimeout(() => exited.resolve(), 5000)
        // taskkill can observe an already-exited process before Node delivers
        // its exit event. Wait for that event before treating a nonzero code
        // as a cleanup failure; do not hide a process that actually remains alive.
        await exited.promise
        if (code !== 0 && child.exitCode === null && child.signalCode === null) {
          throw new Error(`taskkill failed: ${code}`)
        }
      } else {
        child.kill()
        exitTimer = setTimeout(() => exited.resolve(), 5000)
      }
      await exited.promise
      if (child.exitCode === null && child.signalCode === null) {
        throw new Error('pi-argonauts 测试进程没有在 5 秒内退出')
      }
      running = null
    } finally {
      clearTimeout(exitTimer)
    }
  }

  async function cleanup() {
    await stop()
    await receiver?.close()
    receiver = undefined
    if (process.platform === 'win32' && herdrExecutable !== undefined) {
      // taskkill /T can miss an identity reader spawned while it snapshots the
      // tree. The backend is now stopped, so no new readers can appear. Reap
      // only this fixture's copied executable and wait for its handles to close.
      // Get-Process reads the local process table without initializing CIM; still
      // re-open each candidate by PID and verify its full executable path.
      const reaped = Promise.withResolvers<void>()
      const reaper = spawn('powershell.exe', ['-NoProfile', '-Command',
          "$ErrorActionPreference = 'Stop'; $candidates = @(Get-Process -Name 'herdr-fixture' -ErrorAction SilentlyContinue); $candidates | Where-Object { $_.Path -eq $env:HERDR_FIXTURE_EXECUTABLE } | ForEach-Object { $p = Get-Process -Id $_.Id -ErrorAction SilentlyContinue; if ($p -and $p.Path -eq $env:HERDR_FIXTURE_EXECUTABLE) { Stop-Process -InputObject $p -ErrorAction SilentlyContinue; $p.WaitForExit() } }",
        ], { windowsHide: true, stdio: 'ignore', env: { ...process.env, HERDR_FIXTURE_EXECUTABLE: herdrExecutable } })
      reaper.once('error', reaped.reject)
      reaper.once('exit', (code) => code === 0 ? reaped.resolve() : reaped.reject(new Error(`fixture cleanup failed: ${code}`)))
      await reaped.promise
    }
    const eventErrors = path.join(herdrDirectory, 'session-event-errors.jsonl')
    if (herdrExecutable && fs.existsSync(eventErrors)) {
      console.warn('Herdr session event failures:\n' + fs.readFileSync(eventErrors, 'utf8'))
    }
    try {
      fs.chmodSync(storageFile, 0o666)
    } catch {
      // 文件可能不存在。
    }
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
