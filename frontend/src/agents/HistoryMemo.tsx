import { useLayoutEffect, useRef, useState } from 'react'
import { NierButton } from '../app/NierButton'
import { saveAgentMemo, type HistoryDirectory } from '../controllers/agentController'

type MemoProps = {
  directory: HistoryDirectory
  agentId: string
  title: string
  memo?: string
}

type CloseEditor = (savedMemo?: string) => void

export function HistoryMemo({ onEdit, onClose, ...props }: MemoProps & { onEdit: () => void; onClose?: CloseEditor }) {
  const memo = props.directory === 'agent' && !props.memo?.trim() ? undefined : props.memo
  return <div className="history-memo">
    {onClose ? <MemoEditor {...props} onClose={onClose} /> : <>
      {memo !== undefined && (props.directory === 'agent' ? <AgentMemoText text={memo} /> : <p className="history-memo__text">{memo}</p>)}
      <NierButton variant="quiet" onClick={onEdit}>{memo === undefined ? '新增备注' : '编辑备注'}</NierButton>
    </>}
  </div>
}

function AgentMemoText({ text }: { text: string }) {
  const body = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const element = body.current!
    if (/\n[^\n]*\n/.test(text)) {
      setLong(true)
      return
    }
    const measure = () => setLong(element.scrollHeight > Math.ceil(2 * parseFloat(getComputedStyle(element).lineHeight)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])
  return <>
    <p ref={body} className="history-memo__text" data-expanded={expanded}>{text}</p>
    {long && <NierButton variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起全文' : '展开全文'}
    </NierButton>}
  </>
}

function MemoEditor({ directory, agentId, title, memo, onClose }: MemoProps & { onClose: CloseEditor }) {
  const [draft, setDraft] = useState(memo ?? '')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)

  async function save() {
    if (pending) return
    setPending(true)
    setError(false)
    try {
      onClose(await saveAgentMemo(directory, agentId, draft))
    } catch {
      setError(true)
    } finally { setPending(false) }
  }

  return <>
    <label>
      <span>备注内容</span>
      <textarea aria-label={`${title}的备注`} value={draft} disabled={pending} onChange={(event) => setDraft(event.target.value)} rows={4} />
    </label>
    <div className="history-memo__controls">
      <NierButton variant="primary" disabled={pending} onClick={() => void save()}>{pending ? '保存中…' : '保存'}</NierButton>
      <NierButton disabled={pending} onClick={() => onClose()}>取消</NierButton>
    </div>
    {error && <p role="alert">保存备注失败，草稿已保留。请重试。</p>}
  </>
}
