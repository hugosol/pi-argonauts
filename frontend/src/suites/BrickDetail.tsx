import { lazy, memo, Suspense, useEffect, useState } from 'react'
import { NierButton } from '../app/NierButton'
import { brickCheckLabels, type BrickCheck } from '../controllers/environmentController'
import { brickSourceLabels, checkBrick, harnessLabels, readBrickSetup, readResolvedBrick, type Brick, type BrickSetup, type ResolvedBrick } from '../controllers/suiteController'
import './brickDetail.css'

const SetupDocuments = lazy<typeof import('./SuiteDocuments').SetupDocuments>(() => import('./SuiteDocuments').then(
  module => ({ default: module.SetupDocuments }),
  () => ({ default: () => <p className="suites-alert" role="alert">无法加载配置说明，请刷新页面后重试。</p> }),
))

type Result = BrickCheck | string | undefined

export function BrickStatus({ result }: { result: Result }) {
  const state = typeof result === 'string' ? undefined : result?.state
  return <span className="brick-status" data-state={state}>
    {typeof result === 'string' ? result : state ? brickCheckLabels[state] : '暂无检测结果'}
  </span>
}

const BrickDocuments = memo(function BrickDocuments({ id }: { id: string }) {
  const [files, setFiles] = useState<BrickSetup | string>()
  useEffect(() => {
    let current = true
    readBrickSetup(id).then(result => { if (current) setFiles(result) }, error => {
      if (current) setFiles(`无法读取配置说明：${error.message}`)
    })
    return () => { current = false }
  }, [id])

  const loading = <p role="status">正在读取配置说明…</p>
  if (!files) return loading
  if (typeof files === 'string') return <p className="suites-alert" role="alert">{files}</p>
  const markdown = files['setup.md']
  const toml = files['setup.toml']
  const guide = markdown && /\S/.test(markdown) ? markdown : undefined
  const manifest = toml && /\S/.test(toml) ? toml : undefined
  if (!guide && !manifest) return null
  return <Suspense fallback={loading}><SetupDocuments markdown={guide} toml={manifest} /></Suspense>
})

type Inspection = 'checking' | { warnings: string[] } | { error: string }

function BrickInspection({ id, dependencies }: { id: string; dependencies?: string[] }) {
  const [inspection, setInspection] = useState<Inspection>()
  async function inspect() {
    setInspection('checking')
    try { setInspection(await checkBrick(id)) }
    catch (error) { setInspection({ error: error instanceof Error ? error.message : '无法检查资源入口。' }) }
  }

  return <section>
    <div className="brick-detail__actions">
      <h3>依赖与检查</h3>
      <NierButton disabled={inspection === 'checking'} onClick={inspect}>{inspection === 'checking' ? '检查中…' : '检查资源入口'}</NierButton>
    </div>
    {!!dependencies?.length && <div>所需依赖：<code>{dependencies.join('、')}</code></div>}
    <p className="brick-detail__note">检查资源入口不会运行探测命令，也不会更新 Config 检测结果。修改 setup.toml 或 config.toml 后需重启服务。</p>
    {inspection && inspection !== 'checking' && ('error' in inspection ? <p className="suites-alert" role="alert">{inspection.error}</p> :
      <div className="suite-notice" role="status">
        {inspection.warnings.length ? <><strong>本次检查发现以下问题</strong><ul>{inspection.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></> : '本次检查未发现入口问题。'}
        <div>只检查资源入口和声明，不检查技能目录内容，不代表宿主已加载或依赖可用。</div>
      </div>)}
  </section>
}

function Paths({ paths, issues }: { paths: string[]; issues?: ResolvedBrick['issues'] }) {
  const notes = issues?.length ? new Map(issues.map(issue => [issue.index, issue])) : undefined
  return <div className="brick-detail__paths">{paths.map((path, index) => {
    const note = notes?.get(index)
    return <div key={index}>
      <code>{path}</code>
      {note && <div className={note.deferred ? 'brick-detail__note' : 'brick-problem'}>{note.message}</div>}
    </div>
  })}</div>
}

type Preview = { brick: Brick } & (
  | { status: 'loading' }
  | { status: 'ready'; resources: ResolvedBrick }
  | { status: 'failed'; message: string }
)

const BrickResources = memo(function BrickResources({ brick }: { brick: Brick }) {
  const [preview, setPreview] = useState<Preview>()
  const current = preview?.brick === brick ? preview : undefined
  const resolved = current?.status === 'ready' ? current.resources : undefined
  const resources = resolved ?? brick
  const paths = resources.skills.length || resources.extensions.length || resources.prompts.length
  const mcp = Object.keys(resources.mcpServers).length > 0
  const lsp = Object.keys(resources.lspServers).length > 0
  const dap = Object.keys(resources.dapAdapters).length > 0
  if (!paths && !mcp && !lsp && !dap) return null

  async function toggle() {
    if (resolved) return setPreview(undefined)
    const pending: Preview = { brick, status: 'loading' }
    setPreview(pending)
    const next = await readResolvedBrick(brick.id).then<Preview, Preview>(
      resources => ({ brick, status: 'ready', resources }),
      error => ({ brick, status: 'failed', message: error.message }),
    )
    setPreview(previous => previous === pending ? next : previous)
  }

  function pathList(key: 'skills' | 'extensions' | 'prompts') {
    return <Paths paths={resources[key]} issues={resolved?.issues.filter(issue => issue.resource === key)} />
  }
  function native(key: 'mcpServers' | 'lspServers' | 'dapAdapters', group: string) {
    return <>
      <pre>{JSON.stringify({ [group]: resources[key] }, null, 2)}</pre>
      {resolved?.issues.map(issue => issue.resource === key && <div key={issue.message} className="brick-problem">{issue.message}</div>)}
    </>
  }

  return <section className="brick-detail__resources">
    <div className="brick-detail__actions">
      <h3>提供的能力</h3>
      <NierButton disabled={current?.status === 'loading'} onClick={toggle}>
        {current?.status === 'loading' ? '解析中…' : resolved ? '显示原始值' : '显示解析值'}
      </NierButton>
    </div>
    {current?.status === 'failed' && <p className="suites-alert" role="alert">无法解析 Brick：{current.message}</p>}
    {!!resources.skills.length && <>
      <h4>Skills</h4>
      {pathList('skills')}
      <p className="brick-detail__note">
        {brick.harnesses.includes('pi') && 'Pi 会递归查找技能。'}
        {brick.harnesses.includes('omp') && 'OMP 只检查指定目录和直接子目录。'}
        {brick.harnesses.length > 1 && '要同时支持两者，建议使用单个技能目录，或将技能放在集合目录的直接子目录中。'}
      </p>
    </>}
    {!!resources.extensions.length && <><h4>Extensions</h4>{pathList('extensions')}</>}
    {!!resources.prompts.length && <><h4>Prompt Templates</h4>{pathList('prompts')}</>}
    {!!paths && !resolved && <p className="brick-detail__note">相对路径基于部署根目录（主配置 pi-argonauts.toml 所在目录）。</p>}
    {mcp && <><h4>MCP</h4>{native('mcpServers', 'mcpServers')}</>}
    {lsp && <><h4>LSP</h4>{native('lspServers', 'servers')}</>}
    {dap && <><h4>DAP</h4>{native('dapAdapters', 'adapters')}</>}
  </section>
})

export function BrickDetail({ brick, result, showName = true }: { brick: Brick; result: Result; showName?: boolean }) {
  const check = typeof result === 'string' ? undefined : result
  return <section aria-label="Brick 详情" className="brick-detail">
    <header className="brick-detail__overview">
      <div className="brick-detail__title">
        {showName && <h2>{brick.name}</h2>}
        <code>{brick.id}</code>
        <div>Config 检测结果 <BrickStatus result={result} /></div>
      </div>
      {!!check?.issues.length && <ul className="brick-problem">{check.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
      <div className="brick-detail__meta">
        <span>{brick.brickType === 'builtin' ? 'Builtin Brick · 产品内置' : 'Feature Brick · 用户维护的文件'}</span>
        <span>{brick.harnesses.map(host => harnessLabels[host]).join('、')}</span>
        {brick.condition && <span>适用条件：{brick.condition}</span>}
      </div>
      {brick.description?.trim() && <p>{brick.description}</p>}
      {!!brick.sources.length && <div className="brick-detail__sources">{brick.sources.map(({ role, url }, index) =>
        <a key={index} href={url} target="_blank" rel="noopener noreferrer"><span>{brickSourceLabels[role]}</span> {url}</a>
      )}</div>}
    </header>
    <div className="brick-detail__columns">
      <div>
        <BrickResources brick={brick} />
        <section>
          <h3>引用此 Brick 的 Suite</h3>
          {brick.suites.length ? <Paths paths={brick.suites} /> : <p className="brick-detail__note">暂无 Suite 引用。</p>}
        </section>
      </div>
      <div>
        <BrickInspection id={brick.id} dependencies={check?.dependencies} />
        {brick.brickType === 'feature' && <BrickDocuments id={brick.id} />}
      </div>
    </div>
  </section>
}
