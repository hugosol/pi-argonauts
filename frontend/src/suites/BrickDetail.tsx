import { lazy, memo, Suspense, useEffect, useState } from 'react'
import { NierButton } from '../app/NierButton'
import { brickCheckLabels, type BrickCheck } from '../controllers/environmentController'
import { brickSourceLabels, checkBrick, harnessLabels, readBrickSetup, readResolvedBrick, type Brick, type BrickSetup, type ResolvedBrick } from '../controllers/suiteController'
import { Equipment } from './Equipment'
import { capabilities, type Capability } from './SuiteCapabilities'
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

const BrickResources = memo(function BrickResources({ brick, catalog }: { brick: Brick; catalog: boolean }) {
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

  function heading(kind: Capability) {
    return <h4 data-kind={catalog ? kind : undefined}>{capabilities[kind][0]}</h4>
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
      {heading('skills')}
      {pathList('skills')}
      <p className="brick-detail__note">
        {brick.harnesses.includes('pi') && 'Pi 会递归查找技能。'}
        {brick.harnesses.includes('omp') && 'OMP 只检查指定目录和直接子目录。'}
        {brick.harnesses.length > 1 && '要同时支持两者，建议使用单个技能目录，或将技能放在集合目录的直接子目录中。'}
      </p>
    </>}
    {!!resources.extensions.length && <>{heading('extensions')}{pathList('extensions')}</>}
    {!!resources.prompts.length && <>{heading('prompts')}{pathList('prompts')}</>}
    {!!paths && !resolved && <p className="brick-detail__note">相对路径基于部署根目录（主配置 pi-argonauts.toml 所在目录）。</p>}
    {mcp && <>{heading('mcp')}{native('mcpServers', 'mcpServers')}</>}
    {lsp && <>{heading('lsp')}{native('lspServers', 'servers')}</>}
    {dap && <>{heading('dap')}{native('dapAdapters', 'adapters')}</>}
  </section>
})

const fitting = <svg viewBox="0 0 75 50" fill="currentColor">
  <path d="M0 50V0H75L68 3H21L4 20V41Z" />
  <path d="M7 41V22L23 7H59M11 45V29M32 11H48" fill="none" stroke="var(--nier-border)" />
  <path d="M7 4.5 9.5 7 7 9.5 4.5 7Z" fill="var(--nier-raised)" />
  <path d="M61 5l2 2-2 2-2-2Z" />
</svg>
const frame = <span className="brick-detail__frame" aria-hidden="true">{fitting}{fitting}{fitting}{fitting}</span>
const divider = <span className="brick-detail__divider" aria-hidden="true">
  <svg viewBox="-96 -9 192 18" fill="currentColor">
    <path d="M-91 0H-39L-31 -4H-10M10 -4H31L39 0H91" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M-93 -2.5l2.5 2.5-2.5 2.5-2.5-2.5ZM93 -2.5l2.5 2.5-2.5 2.5-2.5-2.5Z" />
    <path d="M0 -8 8 0 0 8-8 0Z" fill="var(--nier-surface)" stroke="currentColor" />
    <path d="M0 -4 4 0 0 4-4 0Z" fill="var(--nier-muted)" />
  </svg>
</span>
const dial = <svg viewBox="-135 -135 270 270" stroke="currentColor" fill="none">
  <path d="M-135 0H135M0 -126V126" strokeDasharray="2 6" />
  <circle r="84" /><circle r="88" /><circle r="102" strokeWidth="1.2" />
  <circle r="96" strokeWidth="6" strokeDasharray="1 5.28" />
  {[0, 45, 90, 135, 180, 225, 270, 315].map(angle => <g key={angle} transform={`rotate(${angle})`}>
    <path d="M-32 -98Q0 -109 32 -98M-20 -84Q0 -89 20 -84" strokeWidth="2" />
    <path d="M0 -112 -5 -102 0 -79 5 -102Z" fill="currentColor" stroke="none" />
    <path d="M0 -103 2 -101 0 -99-2 -101Z" fill="var(--nier-surface)" stroke="none" />
  </g>)}
  <path d="M0 -76 67 -37V37L0 76 -67 37V-37Z" strokeWidth="1.4" />
  <path d="M0 -71 62 -34V34L0 71 -62 34V-34Z" />
</svg>

export function BrickDetail({ brick, result, mobile }: { brick: Brick; result: Result; mobile?: boolean }) {
  const check = typeof result === 'string' ? undefined : result
  const builtin = brick.brickType === 'builtin'
  const type = builtin ? 'Builtin Brick' : 'Feature Brick'
  const owner = builtin ? '产品内置' : '用户维护的文件'
  const hosts = <span>{brick.harnesses.map(host => harnessLabels[host]).join('、')}</span>
  const status = <div>Config 检测结果 <BrickStatus result={result} /></div>
  // The Suite dialog shares the content, not the catalog's presentation.
  const layout = mobile === undefined ? undefined : mobile ? 'handheld' : 'inspection'
  const insignia = mobile !== undefined && <span className="brick-insignia" aria-hidden="true">
    <Equipment brick={brick} mobile={mobile} />
  </span>
  return <section aria-label="Brick 详情" className="brick-detail" data-layout={layout}>
    {layout === 'inspection' && frame}
    <header className="brick-detail__overview">
      {layout === 'inspection' && <div className="brick-detail__inlay" aria-hidden="true">
        <div className="brick-detail__dial">{dial}{insignia}</div>
      </div>}
      {mobile ? <div className="brick-detail__nameplate">
        {insignia}
        <div>
          <strong>{brick.name}</strong>
          {brick.id !== brick.name && <code>{brick.id}</code>}
          <small>{type}</small>
        </div>
        {hosts}
      </div> : <div className="brick-detail__title">
        <h2>{brick.name}</h2>
        <code>{brick.id}</code>
        {status}
      </div>}
      {mobile && <div className="brick-detail__meta">{status}<span>{owner}</span></div>}
      {!!check?.issues.length && <ul className="brick-problem">{check.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
      {(!mobile || brick.condition) && <div className="brick-detail__meta">
        {!mobile && <><span>{type} · {owner}</span>{hosts}</>}
        {brick.condition && <span>适用条件：{brick.condition}</span>}
      </div>}
      {brick.description?.trim() && <p>{brick.description}</p>}
      {!!brick.sources.length && <div className="brick-detail__sources">{brick.sources.map(({ role, url }, index) =>
        <a key={index} href={url} target="_blank" rel="noopener noreferrer"><span>{brickSourceLabels[role]}</span> <span>{url}</span></a>
      )}</div>}
      {mobile && <span className="brick-detail__pixel-rule" aria-hidden="true" />}
      {layout === 'inspection' && divider}
    </header>
    <div className="brick-detail__columns">
      <div>
        <BrickResources brick={brick} catalog={layout !== undefined} />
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
