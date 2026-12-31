import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { inspectTransition } from './catalogTransition'
import { MobileHeader } from '../app/MobileHeader'
import { NierButton } from '../app/NierButton'
import { NierTitleText } from '../app/NierTitleText'
import { AppIcon } from '../app/AppIcon'
import { useIsMobile } from '../app/viewport'
import {
  harnessLabels, nativeResources, readDefinitionIssues, readSuite, reloadDefinitions, suiteRequest,
  SuiteRequestError, type Suite, type SuiteList,
} from '../controllers/suiteController'
import { BrickCatalog, BrickReferences } from './Bricks'
import { BrickLinks } from './BrickLinks'
import { byHost, SuiteCapabilities, type Capability } from './SuiteCapabilities'
import { createEditor, editPackage, hasChanges, packageChanges, type Editor } from './suiteDraft'
import { RepairFields, SuiteIdentity, SuiteProfile } from './SuiteFields'
import { HostFlag, SuiteUnit } from './SuiteUnit'
import { SuiteNavigation } from './SuiteNavigation'
import { SuiteRemoval } from './SuiteRemoval'
import { announceSuiteChange } from './useSuiteRefresh'
import './suites.css'

const suiteDescriptions = {
  system: 'System Suite · 产品内置，只读。按执行条件自动应用，声明不代表已加载。',
  common: 'Common Suite · 用户维护，保存在本实例 SQLite。可编辑和清空，不可删除。修改对本宿主后续会话生效。',
  feature: 'Feature Suite · 用户维护，可编辑、删除和按文件包分享。',
}

type Feedback = { kind: 'error' | 'notice'; message: string }

function FeedbackMessage({ feedback }: { feedback: Feedback }) {
  return feedback.kind === 'error' ? <p className="suites-alert" role="alert">{feedback.message}</p> : <p className="suite-notice" role="status">{feedback.message}</p>
}

// Browsing and editing share one validated snapshot, including its file versions.
async function readSnapshot(id: string) {
  const source = await readSuite(id)
  const saved = editPackage(source, false)
  if (!saved.fields) throw new Error('suite.json 已损坏，请重新加载定义后修复。')
  if (!source.composition && !source.brickError) throw new Error('Suite 组合结果无效，请重新读取。')
  return saved
}

type DefinitionView = 'suite' | 'brick'

export function SuitesPanel({ active, onIssueCount }: {
  active: DefinitionView | null
  onIssueCount?: (counts: Record<DefinitionView, number>) => void
}) {
  const mobile = useIsMobile()
  const [data, setData] = useState<SuiteList | null>(null)
  const [selected, setSelected] = useState<Suite | null>(null)
  const [pending, setPending] = useState<{ suite: Suite; kind: Capability | null } | null>(null)
  const [reveal, setReveal] = useState(false)
  const [snapshot, setSnapshot] = useState<Editor | null>(null)
  const [draft, setDraft] = useState<Editor | null>(null)
  const [showFixed, setShowFixed] = useState(false)
  const [identity, setIdentity] = useState(false)
  const [expanded, setExpanded] = useState<Capability | null>(null)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [brickFeedback, setBrickFeedback] = useState<Feedback | null>(null)
  const panel = useRef<HTMLElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const origin = useRef<{ label: string; scroll: number } | null>(null)
  const dirty = draft !== null && hasChanges(draft)
  const editor = draft ?? snapshot
  const workspace = !!(selected || draft)

  useEffect(() => {
    if (!onIssueCount) return
    let current = true
    readDefinitionIssues().then(issues => {
      if (!current) return
      onIssueCount({ suite: issues.suites.length, brick: issues.bricks.length })
    }, () => {
      if (!current || !data) return
      onIssueCount({ suite: data.errors.length, brick: 0 })
    })
    return () => { current = false }
  }, [data, onIssueCount])

  useEffect(() => {
    if (!dirty) return
    const leave = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [dirty])

  async function run(action: () => Promise<void>, report = setFeedback) {
    setBusy(true)
    report(null)
    try { await action() }
    catch (error) {
      const message = error instanceof Error ? error.message : '无法连接 Suite 服务。'
      const conflict = error instanceof SuiteRequestError && error.code === 'suite-conflict'
      report({ kind: 'error', message: conflict ? `${message} 文件已被其他人修改。当前草稿已保留，请复制需要的内容后点击“重新加载定义”。` : message })
    } finally { setBusy(false) }
  }

  function select(next: Suite | null, kind = expanded, saved: Editor | null = null) {
    setPending(null)
    setSelected(next)
    setReveal(!!saved)
    setDraft(null)
    setIdentity(false)
    setFeedback(null)
    if (next !== selected) {
      setSnapshot(saved)
      setShowFixed(false)
    }
    setExpanded(next && kind && byHost[next.harness].includes(kind) ? kind : null)
  }

  useEffect(() => {
    if (active !== 'suite' || draft || busy) return
    void run(async () => {
      const result = await suiteRequest()
      const next = result.suites.find(item => item.id === selected?.id) ?? null
      const saved = next ? await readSnapshot(next.id) : null
      setData(result)
      select(next, expanded, saved)
    })
  }, [active])

  // A save or definition refresh invalidates the old file versions without navigating.
  useEffect(() => {
    if (!selected || snapshot) return
    let current = true
    readSnapshot(selected.id).then(saved => {
      if (current) setSnapshot(saved)
    }, error => {
      if (current) setFeedback({ kind: 'error', message: `无法读取 Suite：${error.message}` })
    })
    return () => { current = false }
  }, [selected, snapshot])

  useLayoutEffect(() => {
    if (!pending) return
    if (active !== 'suite') {
      setPending(null)
      return
    }
    const { suite, kind } = pending
    let current = true
    readSnapshot(suite.id).then(saved => {
      if (!current) return
      inspectTransition(mobile, () => {
        // The user can navigate again between capture and the browser's update callback.
        if (current) select(suite, kind, saved)
      })
    }, error => {
      if (!current) return
      setPending(null)
      setFeedback({ kind: 'error', message: `无法读取 Suite「${suite.name}」：${error.message}` })
    })
    return () => { current = false }
  }, [pending, active])

  function canLeave() {
    return !busy && (!dirty || window.confirm('放弃未保存的 Suite 修改？'))
  }

  function publish(result: SuiteList) {
    setData(result)
    announceSuiteChange()
  }

  function reload() {
    if (!canLeave()) return
    const report = active === 'brick' ? setBrickFeedback : setFeedback
    void run(async () => {
      const result = await reloadDefinitions()
      publish(result)
      const id = selected?.id ?? draft?.source?.id
      const next = result.suites.find(suite => suite.id === id)
      if (active === 'suite' && workspace && !next) returnToCatalog()
      else select(next ?? null)
      report({ kind: 'notice', message: '已重新加载 Suite 和 Brick 定义。修改 setup.toml 或 config.toml 后需重启服务。' })
    }, report)
  }

  useLayoutEffect(() => {
    if (workspace) {
      detail.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    } else if (origin.current) {
      const { label, scroll } = origin.current
      const target = panel.current?.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(label)}"]`)
      const fallback = panel.current?.querySelector<HTMLInputElement>('input[type="search"]')
      ;(target ?? fallback)?.focus({ preventScroll: true })
      window.scrollTo(0, scroll)
      origin.current = null
    }
  }, [workspace, selected?.id])

  function rememberOrigin() {
    if (!workspace) origin.current = { label: document.activeElement?.getAttribute('aria-label') ?? '', scroll: window.scrollY }
  }

  function open(next: Suite, kind = expanded) {
    if (pending?.suite === next && pending.kind === kind) return
    if (!pending && !canLeave()) return
    if (next === selected) {
      setPending(null)
      if (draft && !pending) select(next)
      return
    }
    rememberOrigin()
    setFeedback(null)
    setPending({ suite: next, kind })
  }

  function create(host: Suite['harness']) {
    rememberOrigin()
    setFeedback(null)
    setIdentity(true)
    setDraft(createEditor(host))
  }

  function repair(id: string) {
    void run(async () => {
      const source = await readSuite(id)
      if (source.suiteType === 'system') return
      rememberOrigin()
      setDraft(editPackage(source, source.suiteType === 'feature' && !source.brickError && !source.composition))
    })
  }

  function returnToCatalog(deleted = false) {
    if (deleted && origin.current) origin.current.label = '创建 Suite'
    select(null)
  }

  function cancel(backToList: boolean) {
    if (!canLeave()) return
    if (backToList) {
      setPending(null)
      inspectTransition(mobile, () => returnToCatalog())
    } else if (!selected) returnToCatalog()
    else {
      setDraft(null)
      setFeedback(null)
      requestAnimationFrame(() => detail.current?.focus())
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!draft || busy) return
    if (identity) {
      if (data?.suites.some(item => item.id === draft.id) || data?.errors.some(item => item.id === draft.id)) {
        setFeedback({ kind: 'error', message: 'Suite ID 已存在，请使用其他 ID。' })
        return
      }
      setFeedback(null)
      setIdentity(false)
      requestAnimationFrame(() => detail.current?.focus())
      return
    }
    void run(async () => {
      const changes = packageChanges(draft)
      if (!Object.keys(changes.files).length) {
        setFeedback({ kind: 'notice', message: '没有需要保存的修改。' })
        return
      }
      const result = draft.source ? await suiteRequest('PUT', changes.id, changes) : await suiteRequest('POST', undefined, changes)
      const saved = result.suites.find(suite => suite.id === changes.id)
      if (!saved) throw new Error(result.errors.find(error => error.id === changes.id)?.message ?? '未能确认 Suite 已保存，请重新加载定义。')
      publish(result)
      select(saved)
      setFeedback({ kind: 'notice', message: 'Suite 已保存。' })
      requestAnimationFrame(() => detail.current?.focus())
    })
  }

  function removed(result: SuiteList) {
    publish(result)
    returnToCatalog(true)
    setFeedback({ kind: 'notice', message: 'Suite 已删除。' })
  }

  const feedbackNode = active === 'suite' && feedback && <FeedbackMessage feedback={feedback} />
  const reloadButton = <NierButton variant="quiet" disabled={busy || !!pending} onClick={reload}
    title="从磁盘读取 Suite 和 Brick 资源定义。修改 setup.toml 或 config.toml 后需重启服务。">重新加载定义</NierButton>
  const bricks = active === 'brick'
  const fields = editor?.fields
  const workspaceTitle = identity ? '创建 Suite' : draft && !fields ? `修复 ${draft.id}`
    : fields?.name.trim() || selected?.name || editor?.id
  const type = editor?.source?.suiteType ?? 'feature'
  const combined = type === 'feature' ? editor?.source?.effectiveComposition : undefined
  const fixed = !!combined && showFixed
  const composition = fixed ? combined : editor?.source?.composition
  // A switch, save, or change of scope can remove the category that was open.
  if (expanded && !draft && composition) {
    const empty = expanded === 'mcp' || expanded === 'lsp' || expanded === 'dap'
      ? !Object.keys(composition[nativeResources[expanded]]).length : !composition[expanded].length
    if (empty) setExpanded(null)
  }
  const references = !identity && fields && data && <BrickReferences key="references" mobile={mobile} editor={editor} editing={!!draft}
    onChange={setDraft} suites={data} fixed={fixed} category={draft ? null : expanded} />
  return <>
    <div id="panel-brick" role="tabpanel" aria-labelledby="tab-brick" className="tabpanel" hidden={!bricks}>
      <section className="workbench suites-panel suite-catalog" aria-label="Brick 清单">
        {!mobile && <header className="work-actions">
          <h1>
            <span className="brick-sign" aria-hidden="true">
              <svg viewBox="0 0 66 60" fill="currentColor">
                <path d="M0 5 4 2 8 5 4 8ZM58 5 62 2 66 5 62 8Z" />
                <path d="M4 5H62M16 5V16M50 5V16" stroke="currentColor" strokeWidth="1.6" />
                <path d="M10 14H56V48L33 60 10 48Z" />
                <path d="M13 17H53V46L33 56 13 46Z" stroke="var(--nier-control)" />
              </svg>
              <AppIcon name="brickCard" />
            </span>
            <NierTitleText>Brick</NierTitleText>
          </h1>
          {reloadButton}
        </header>}
        {bricks && brickFeedback && <FeedbackMessage feedback={brickFeedback} />}
        <BrickCatalog suites={data} active={bricks} mobile={mobile} reload={reloadButton} />
      </section>
    </div>
    <div id="panel-suite" role="tabpanel" aria-labelledby="tab-suite" className="tabpanel" hidden={active !== 'suite'}>
    <section className="workbench suites-panel" aria-label="Suite 管理" ref={panel}>
    {!data ? <>
      {feedbackNode || <p role="status">正在读取 Suite…</p>}
      {feedbackNode && (mobile ? <MobileHeader title="Suite" more={reloadButton} /> : reloadButton)}
    </> : <>
      <SuiteNavigation data={data} reload={reloadButton} notice={feedbackNode} current={selected?.id} pending={pending?.suite.id}
        workspaceTitle={mobile && workspace && pending ? pending.suite.name : workspaceTitle}
        active={active === 'suite'} mobile={mobile} busy={busy}
        onCreate={create} onSelect={open} onRepair={repair} onBack={() => cancel(true)} />
      {workspace && <div key={selected?.id} className="suite-workspace" tabIndex={-1} ref={detail}
        data-reveal={reveal} aria-busy={!!pending} inert={!!pending}>
        {!editor || (!draft && !fields) ? feedbackNode || <p role="status">正在读取 Suite…</p> :
          <form aria-label={draft ? 'Suite 编辑' : 'Suite 概览'} onSubmit={save}>
            <fieldset disabled={busy || !!pending}>
              <header className="suite-heading work-actions">
                {(!mobile || (!identity && fields)) && <div className="suite-title">
                  {identity || !fields ? <h2>{workspaceTitle}</h2> : <>
                    {!(draft && type === 'feature') && <SuiteUnit host={fields.harness} type={type} icon={fields.icon} large={!mobile} />}
                    <div>{draft && type === 'feature' ? <input aria-label="Suite 名称" className="suite-input" value={fields.name} required pattern=".*\S.*"
                      onChange={event => setDraft({ ...draft, fields: { ...fields, name: event.target.value } })} /> : !mobile && <h2>{fields.name}</h2>}
                      <span className="suite-host"><HostFlag host={fields.harness} />{harnessLabels[fields.harness]}</span>
                    </div>
                    <code>{editor.id}</code>
                  </>}
                </div>}
                {draft ? <>
                  {dirty && !identity && <span className="suite-dirty">未保存</span>}
                  <NierButton onClick={() => cancel(false)}>取消编辑</NierButton>
                  <NierButton variant="primary" type="submit" disabled={!identity && !dirty}>{identity ? '下一步' : '保存 Suite'}</NierButton>
                </> : <>
                  {type === 'feature' && <SuiteRemoval id={editor.id} disabled={busy} onRemoved={removed} />}
                  {type !== 'system' && <NierButton variant="primary" onClick={() => { setFeedback(null); setDraft(editor) }}>编辑 Suite</NierButton>}
                </>}
              </header>
              {feedbackNode}
              {!identity && fields && (draft && type === 'feature'
                ? <SuiteProfile editor={editor} onChange={setDraft} />
                : fields.description && <p className="suite-purpose">{fields.description}</p>)}
              {!identity && <div className="suite-description">{suiteDescriptions[type]}</div>}
              {editor.source?.brickError && <p className="suites-alert" role="alert">
                {editor.source.composition ? '以下配置未参与组合。' : '已保存的 Suite 无法组合。'}{editor.source.brickError}</p>}
              <BrickLinks key={editor.id} composition={draft ? undefined : composition}>
                {draft && references}
                {combined && <label className="suite-fixed-toggle">
                  <input type="checkbox" checked={fixed} onChange={event => setShowFixed(event.target.checked)} />显示固定资源
                </label>}
                {!identity && type === 'feature' && fields?.harness === 'pi' && <label className="suite-mode">
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
                    <path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 3l-4 18" />
                  </svg>
                  <span>Codemode only</span>
                  <input type="checkbox" role="switch"
                    checked={fields.codemode === 'only'} onChange={event => {
                      if (!draft) setFeedback(null)
                      setDraft({ ...editor, fields: { ...fields, codemode: event.target.checked ? 'only' : 'on' } })
                    }} />
                </label>}
                {identity ? <SuiteIdentity editor={editor} onChange={setDraft} /> : !fields ? <>
                  <p className="suites-alert">{data.errors.find(error => error.id === editor.id)?.message}</p>
                  <RepairFields editor={editor} onChange={setDraft} />
                </> : <SuiteCapabilities editor={editor} onChange={setDraft} editing={!!draft} composition={composition} fixed={fixed}
                  expanded={expanded} onExpand={setExpanded} />}
                {!draft && references}
              </BrickLinks>
            </fieldset>
          </form>}
      </div>}
    </>}
    </section>
    </div>
  </>
}
