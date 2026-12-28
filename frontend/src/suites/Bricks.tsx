import { useEffect, useState } from 'react'
import { brickSourceLabels, checkBrick, harnessLabels, readBricks, type Brick, type BrickList, type Suite, type SuiteList } from '../controllers/suiteController'
import { brickCheckLabels, requestEnvironment, type BrickCheck } from '../controllers/environmentController'
import { BrickGuide, SuiteDialog } from './SuiteDialog'
import { NierButton } from '../app/NierButton'
import type { EditProps } from './SuiteFields'
import './bricks.css'

type Checks = Map<string, BrickCheck> | string

function useBricks(refresh: SuiteList) {
  const [list, setList] = useState<BrickList | null>(null)
  const [failed, setFailed] = useState(false)
  const [checks, setChecks] = useState<Checks>('正在读取…')
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    let timer: number | undefined
    function readChecks() {
      void requestEnvironment({ signal }).then(result => {
        if (signal.aborted) return
        if (result === 'forbidden') setChecks('仅服务所在机器可查看')
        else if (result.running) {
          setChecks('检测中…')
          timer = window.setTimeout(readChecks, 750)
        } else setChecks(new Map(result.bricks.map(item => [item.id, item])))
      }, () => { if (!signal.aborted) setChecks('无法读取检测状态') })
    }
    setList(null)
    setFailed(false)
    setChecks('正在读取…')
    readChecks()
    readBricks().then(result => { if (!signal.aborted) setList(result) }, () => { if (!signal.aborted) setFailed(true) })
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [refresh])
  return { list, failed, checks }
}

function CheckStatus({ checks, id }: { checks: Checks; id: string }) {
  const state = typeof checks === 'string' ? undefined : checks.get(id)?.state
  return <span className="brick-status" data-state={state}>
    {typeof checks === 'string' ? checks : state ? brickCheckLabels[state] : '暂无检测结果'}
  </span>
}

function matches(brick: Brick, needle: string) {
  if (!needle) return true
  const contains = (value: string) => value.toLowerCase().includes(needle)
  return contains(brick.name) || contains(brick.id) || contains(brick.description ?? '') || brick.sources.some(source => contains(source.url))
    || brick.skills.some(contains) || brick.extensions.some(contains) || brick.prompts.some(contains)
    || Object.keys(brick.mcpServers).some(contains) || Object.keys(brick.lspServers).some(contains)
    || Object.keys(brick.dapAdapters).some(contains) || brick.suites.some(contains)
}

const brickTypes = { builtin: 'Builtin', feature: 'Feature' }

function hosts(brick: Brick) {
  return brick.harnesses.map(host => harnessLabels[host]).join('、')
}

export function BrickReferences({ editor, editing, onChange, suites }: EditProps & { suites: SuiteList; editing: boolean }) {
  const { list, failed, checks } = useBricks(suites)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Brick>()
  const fields = editor.fields!
  const { harness, bricks } = fields
  const needle = query.trim().toLowerCase()
  const candidates = editing ? list?.bricks.filter(brick => brick.harnesses.includes(harness) && matches(brick, needle)) : undefined

  function replace(ids: string[]) {
    onChange({ ...editor, fields: { ...fields, bricks: ids } })
  }

  function move(index: number, offset: number) {
    const ids = bricks.slice()
    ids[index] = bricks[index + offset]
    ids[index + offset] = bricks[index]
    replace(ids)
  }

  return <>
    {editing && <span>保存后更新资源。同一个 Brick 按最后一次引用的位置展开一次。同类同名的 MCP、LSP 服务和 DAP 调试器采用最后一项声明，Suite 自有声明优先。</span>}
    {bricks.length > 0 && <>
      <span>Brick 检查不涵盖 Suite 自有资源。</span>
      <ol className="brick-order">{bricks.map((id, index) => {
        const brick = list?.bricks.find(item => item.id === id)
        return <li key={index}>
          {brick ? <NierButton variant="quiet" className="brick-reference" aria-haspopup="dialog" aria-label={`查看 Brick ${id} 详情`}
            onClick={() => setSelected(brick)}><code>{id}</code></NierButton> : <code>{id}</code>}
          {list && !brick ? <span className="brick-problem">{list.errors.find(error => error.id === id)?.message ?? '不存在'}</span> :
            <CheckStatus checks={checks} id={id} />}
          {brick && !brick.harnesses.includes(harness) && <span className="brick-problem">不适用于 {harnessLabels[harness]}</span>}
          {editing && <>
            <NierButton variant="quiet" aria-label={`上移 Brick ${id}`} disabled={!index} onClick={() => move(index, -1)}>上移</NierButton>
            <NierButton variant="quiet" aria-label={`下移 Brick ${id}`} disabled={index === bricks.length - 1} onClick={() => move(index, 1)}>下移</NierButton>
            <NierButton variant="danger" aria-label={`移除 Brick ${id}`} onClick={() => replace(bricks.filter((_, i) => i !== index))}>移除</NierButton>
          </>}
        </li>
      })}</ol>
    </>}
    {selected && <SuiteDialog title="Brick 详情" onClose={() => setSelected(undefined)}>
      <BrickDetail brick={selected} checks={checks} />
    </SuiteDialog>}
    {failed ? <p role="alert" className="suites-alert">无法读取 Brick 清单。请重新打开 Suite。</p> : !editing ? null : !candidates ?
      <span role="status">正在读取 Brick…</span> : <div className="brick-picker">
        <input type="search" aria-label="搜索可添加的 Brick" placeholder="搜索可添加的 Brick…" className="suite-input" value={query}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} onChange={event => setQuery(event.target.value)} />
        <div>{candidates.length ? candidates.map(brick => <NierButton key={brick.id} aria-label={`添加 Brick ${brick.id}`}
          title={brick.description} onClick={() => { replace([...bricks, brick.id]); setQuery('') }}>
          ＋ {brick.name} · {brick.id} · {brickTypes[brick.brickType]}
        </NierButton>) : <span>{needle ? '没有匹配的 Brick。' : '没有可添加的 Brick。'}</span>}</div>
      </div>}
  </>
}

type Inspection = 'checking' | { warnings: string[] } | { error: string }

function BrickDetail({ brick, checks }: { brick: Brick; checks: Checks }) {
  const [guide, setGuide] = useState(false)
  const [inspection, setInspection] = useState<Inspection>()
  const result = typeof checks === 'string' ? undefined : checks.get(brick.id)

  async function inspect() {
    setInspection('checking')
    try { setInspection(await checkBrick(brick.id)) }
    catch (error) { setInspection({ error: error instanceof Error ? error.message : '无法检查资源入口。' }) }
  }

  return <>
    <section aria-label="Brick 详情" className="brick-detail">
      <header className="work-actions">
        <h2>{brick.name}</h2>
        <NierButton variant="quiet" aria-haspopup="dialog" onClick={() => setGuide(true)}>配置说明</NierButton>
        <NierButton disabled={inspection === 'checking'} onClick={inspect}>{inspection === 'checking' ? '检查中…' : '检查资源入口'}</NierButton>
      </header>
      <div>Config 检测结果 <CheckStatus checks={checks} id={brick.id} /></div>
      {!!result?.dependencies.length && <div>所需依赖：{result.dependencies.join('、')}</div>}
      {!!result?.issues.length && <ul className="brick-problem">{result.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
      <p>检查资源入口不会运行探测命令，也不会更新 Config 检测结果。修改 setup.toml 或 config.toml 后需重启服务。</p>
      {inspection && inspection !== 'checking' && ('error' in inspection ? <p className="suites-alert" role="alert">{inspection.error}</p> :
        <div className="suite-notice" role="status">
          {inspection.warnings.length ? <><strong>本次检查发现以下问题</strong><ul>{inspection.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></> : '本次检查未发现入口问题。'}
          <div>只检查资源入口和声明，不检查技能目录内容，不代表宿主已加载或依赖可用。</div>
        </div>)}
      <dl>
        <dt>Brick ID</dt><dd><code>{brick.id}</code></dd>
        <dt>类型</dt><dd>{brickTypes[brick.brickType]} Brick · {brick.brickType === 'builtin' ? '产品内置' : '用户维护的文件'}</dd>
        {brick.condition && <><dt>适用条件</dt><dd>{brick.condition}</dd></>}
        <dt>描述</dt><dd>{brick.description || '未填写'}</dd>
        <dt>来源</dt><dd>{brick.sources.length ? brick.sources.map(({ role, url }, index) =>
          <a key={index} href={url} target="_blank" rel="noopener noreferrer"><span>{brickSourceLabels[role]}</span> {url}</a>
        ) : '未填写'}</dd>
        <dt>适用宿主</dt><dd>{hosts(brick)}</dd>
        <dt>引用此 Brick 的 Suite</dt><dd>{brick.suites.length ? brick.suites.map(id => <code key={id}>{id}</code>) : '暂无 Suite 引用。'}</dd>
      </dl>
      <p>相对路径基于部署根目录（主配置 pi-argonauts.toml 所在目录）。</p>
      <h3>Skills</h3>
      {brick.skills.length ? brick.skills.map(path => <code key={path}>{path}</code>) : '未声明'}
      <p>Pi 会递归查找技能。OMP 只检查指定目录和直接子目录。要同时支持两者，建议使用单个技能目录，或将技能放在集合目录的直接子目录中。</p>
      <h3>Extensions</h3>
      {brick.extensions.length ? brick.extensions.map(path => <code key={path}>{path}</code>) : '未声明'}
      <h3>Prompt Templates</h3>
      {brick.prompts.length ? brick.prompts.map(path => <code key={path}>{path}</code>) : '未声明'}
      <h3>MCP</h3>
      {Object.keys(brick.mcpServers).length ? <pre>{JSON.stringify({ mcpServers: brick.mcpServers }, null, 2)}</pre> : '未声明'}
      <h3>LSP</h3>
      {Object.keys(brick.lspServers).length ? <pre>{JSON.stringify({ servers: brick.lspServers }, null, 2)}</pre> : '未声明'}
      <h3>DAP</h3>
      {Object.keys(brick.dapAdapters).length ? <pre>{JSON.stringify({ adapters: brick.dapAdapters }, null, 2)}</pre> : '未声明'}
    </section>
    {guide && <BrickGuide id={brick.id} onClose={() => setGuide(false)} />}
  </>
}

export function BrickCatalog({ suites }: { suites: SuiteList }) {
  const { list, failed, checks } = useBricks(suites)
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<Suite['harness'] | 'all'>('all')
  const [id, setId] = useState('')
  if (failed) return <p role="alert" className="suites-alert">无法读取 Brick 清单。请重新打开清单。</p>
  if (!list) return <p role="status">正在读取 Brick…</p>
  const needle = query.trim().toLowerCase()
  const visible = list.bricks.filter(brick => (scope === 'all' || brick.harnesses.includes(scope)) && matches(brick, needle))
  const errors = list.errors.filter(error => scope === 'all' && `${error.id} ${error.message} ${error.suites.join(' ')}`.toLowerCase().includes(needle))
  const selected = visible.find(brick => brick.id === id) ?? visible[0]
  return <>
    <div className="suite-search">
      <input className="suite-input" type="search" aria-label="搜索 Brick" placeholder="搜索名称、ID、描述、来源或资源…"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="suites-filters" role="group" aria-label="按宿主筛选">
        {(['all', 'omp', 'pi'] as const).map(host => <button type="button" key={host} aria-pressed={scope === host} onClick={() => setScope(host)}>
          {host === 'all' ? '全部' : harnessLabels[host]}
        </button>)}
      </div>
    </div>
    {!visible.length && !errors.length && <p>{needle || scope !== 'all' ? '没有匹配的 Brick。' : '尚未定义 Brick。'}</p>}
    <div className="brick-catalog">
      <div className="brick-options">
        {errors.map(error => <div className="suites-alert" key={error.id}>
          <code>{error.id}</code><div>{error.message}</div>
          <div>{error.suites.length ? `引用 Suite：${error.suites.join('、')}` : '暂无 Suite 引用。'}</div>
        </div>)}
        {visible.map(brick => <button className="work-option" type="button" key={brick.id} aria-label={`${brick.name} · ${brick.id}`}
          aria-pressed={selected === brick} onClick={() => setId(brick.id)}>
          <strong>{brick.name}</strong><small>{brickTypes[brick.brickType]} · {hosts(brick)}</small><code>{brick.id}</code>
        </button>)}
      </div>
      {selected && <BrickDetail key={selected.id} brick={selected} checks={checks} />}
    </div>
  </>
}
