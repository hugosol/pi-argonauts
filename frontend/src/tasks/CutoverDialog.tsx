import { useLayoutEffect, useRef, useState } from 'react'

import { NierButton } from '../app/NierButton'
import { fetchTasks, updateModelCutover, type ModelCutover, type TaskList, type TaskOptions } from '../controllers/taskController'

export function CutoverDialog({ options, onUpdate, onClose }: {
  options: TaskOptions
  onUpdate: (list: TaskList) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<Pick<ModelCutover, 'model' | 'thinking'> | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    let cancelled = false
    void fetchTasks().then(result => {
      if (cancelled) return
      if (result.kind !== 'ok') {
        setError(result.kind === 'rejected' ? result.message : '无法读取 Cutover 设置，请重新打开。')
        return
      }
      onUpdate(result)
      const saved = result.options.cutover
      setDraft({ model: saved?.model ?? '', thinking: saved?.thinking ?? '' })
    })
    return () => {
      cancelled = true
      element.close()
    }
  }, [onUpdate])

  const saved = options.cutover
  const choices = options.cutoverThinking ?? {}
  const models = options.models.filter(id => id !== 'default' && choices[id]?.some(level => level !== 'default'))
  const model = draft && models.includes(draft.model) ? draft.model : ''
  const levels = model ? choices[model].filter(level => level !== 'default') : []
  const thinking = draft && levels.includes(draft.thinking) ? draft.thinking : ''

  async function save(input: ModelCutover) {
    setSaving(true)
    setError(null)
    const result = await updateModelCutover(input)
    if (result.kind === 'ok') {
      onUpdate(result)
      onClose()
    } else {
      setSaving(false)
      setError(result.kind === 'rejected' ? result.message : '无法确认 Cutover 保存结果，请重新打开设置核对。')
    }
  }

  return <dialog ref={dialog} className="dock-dialog nier-dialog task-cutover-dialog" data-testid="task-cutover-dialog"
    aria-labelledby="task-cutover-title" aria-describedby="task-cutover-scope"
    onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
    <h2 id="task-cutover-title" className="dock-dialog__title">Cutover 设置</h2>
    <p id="task-cutover-scope" className="dock-dialog__hint">
      此设置对连接到本服务的所有设备生效。自动发起 Agent（包括 Trigger 和 Map 节点）时强制使用所选模型和思考级别。手动发起时仅预填，可单次改选。不会修改 Task 或影响已有会话。
    </p>
    {!draft && !error && <p role="status">正在读取 Cutover 设置……</p>}
    {draft && <>
      {saved?.error && <p className="dock-feedback" data-kind="error" role="alert">{saved.model} · {saved.thinking}：{saved.error}</p>}
      {models.length === 0 && <p className="dock-dialog__hint" role="status">暂无 OMP、Pi 和 pi-durable 共同支持的模型与思考级别。</p>}
      <div className="task-field">
        <label className="dock-form__label" htmlFor="task-cutover-model">模型</label>
        <select id="task-cutover-model" data-testid="task-cutover-model" className="dock-form__input dock-form__select"
          value={model} disabled={saving || !models.length}
          onChange={event => setDraft({ model: event.target.value, thinking: '' })}>
          <option value="" disabled>请选择模型</option>
          {models.map(id => <option key={id} value={id}>{options.labels?.models?.[id] ?? id}</option>)}
        </select>
      </div>
      <div className="task-field">
        <label className="dock-form__label" htmlFor="task-cutover-thinking">思考级别</label>
        <select id="task-cutover-thinking" data-testid="task-cutover-thinking" className="dock-form__input dock-form__select"
          value={thinking} disabled={saving || !model}
          onChange={event => setDraft({ model, thinking: event.target.value })}>
          <option value="" disabled>请选择思考级别</option>
          {levels.map(level => <option key={level} value={level}>{level}</option>)}
        </select>
      </div>
    </>}
    {error && <p className="dock-feedback" data-kind="error" role="alert">{error}</p>}
    {saving && <p role="status">正在保存……</p>}
    <div className="dock-dialog__actions">
      {draft && saved?.enabled && <NierButton variant="danger" data-testid="task-cutover-disable" disabled={saving}
        onClick={() => void save({ enabled: false, model: saved.model, thinking: saved.thinking })}>关闭 Cutover</NierButton>}
      <NierButton variant="quiet" data-testid="task-cutover-cancel" disabled={saving} onClick={onClose}>取消</NierButton>
      {draft && <NierButton variant="primary" data-testid="task-cutover-save" disabled={saving || !model || !thinking}
        onClick={() => void save({ enabled: true, model, thinking })}>{saved?.enabled ? '保存修改' : '开启 Cutover'}</NierButton>}
    </div>
  </dialog>
}
