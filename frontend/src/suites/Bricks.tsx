import { useEffect, useState } from 'react'
import { brickSourceLabels, harnessLabels, readBricks, type Brick, type BrickList, type Suite, type SuiteList } from '../controllers/suiteController'
import { NierButton } from '../app/NierButton'
import type { EditProps } from './SuiteFields'
import './bricks.css'

function useBricks(refresh: SuiteList) {
  const [list, setList] = useState<BrickList | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    setList(null)
    setFailed(false)
    readBricks().then(result => { if (current) setList(result) }, () => { if (current) setFailed(true) })
    return () => { current = false }
  }, [refresh])
  return { list, failed }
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

export function EditableBricks({ editor, onChange, suites }: EditProps & { suites: SuiteList }) {
  const { list, failed } = useBricks(suites)
  const [query, setQuery] = useState('')
  const fields = editor.fields!
  const { harness, bricks } = fields
  const needle = query.trim().toLowerCase()
  const candidates = list?.bricks.filter(brick => brick.harnesses.includes(harness) && matches(brick, needle))

  function problem(id: string) {
    if (!list) return
    const brick = list.bricks.find(item => item.id === id)
    if (!brick) return list.errors.find(error => error.id === id)?.message ?? '不存在'
    if (!brick.harnesses.includes(harness)) return `不适用于 ${harnessLabels[harness]}`
  }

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
    <span>保存后更新资源。同一个 Brick 按最后一次引用的位置展开一次。同类同名的 MCP、LSP 服务和 DAP 调试器采用最后一项声明，Suite 自有声明优先。</span>
    {bricks.length > 0 && <ol className="brick-order">{bricks.map((id, index) => <li key={index}>
      <code>{id}</code><span className="brick-problem">{problem(id)}</span>
      <NierButton variant="quiet" aria-label={`上移 Brick ${id}`} disabled={!index} onClick={() => move(index, -1)}>上移</NierButton>
      <NierButton variant="quiet" aria-label={`下移 Brick ${id}`} disabled={index === bricks.length - 1} onClick={() => move(index, 1)}>下移</NierButton>
      <NierButton variant="danger" aria-label={`移除 Brick ${id}`} onClick={() => replace(bricks.filter((_, i) => i !== index))}>移除</NierButton>
    </li>)}</ol>}
    {failed ? <p role="alert" className="suites-alert">无法读取 Brick 清单。请重新打开编辑界面。</p> : !candidates ?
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

function BrickDetail({ brick }: { brick: Brick }) {
  return <section aria-label="Brick 详情" className="brick-detail">
    <h2>{brick.name}</h2>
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
}

export function BrickCatalog({ suites }: { suites: SuiteList }) {
  const { list, failed } = useBricks(suites)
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
      {selected && <BrickDetail brick={selected} />}
    </div>
  </>
}
