import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { NierButton } from '../app/NierButton'
import type { Task } from '../controllers/taskController'
import { BackgroundArt, useBackgrounds } from './BackgroundLibrary'
import { TaskCardPreview } from './TaskCard'
import { TaskLandscape, landscapes } from './TaskLandscape'
import './card-appearance.css'

type Props = {
  task: Task
  model: string
  thinking: string
  disabled: boolean
  onChange: (value: NonNullable<Task['cardStyle']>) => void
}
const faces = { front: '正面', back: '背面' }
const choices = [['default', '默认'], ...landscapes] as const

export function CardAppearance({ task, model, thinking, disabled, onChange }: Props) {
  const [face, setFace] = useState<keyof typeof faces>('front')
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const { backgrounds, issues, refresh, loading } = useBackgrounds()
  const selected = task.cardStyle?.[face] ?? 'default'
  const preview = <TaskCardPreview task={task} face={face} model={model} thinking={thinking} />
  function label(side: keyof typeof faces) {
    const id = task.cardStyle?.[side] ?? 'default'
    return choices.find(([key]) => key === id)?.[1] ?? backgrounds.get(id)?.name ??
      (loading ? id : `${id}（背景不可用）`)
  }
  useLayoutEffect(() => {
    if (!open) return
    const modal = dialog.current!
    modal.showModal()
    modal.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
    return () => modal.close()
  }, [open])
  function option(id: string, name: string, css?: string) {
    return <button key={id} type="button" aria-pressed={selected === id} aria-label={name} title={name}
      onClick={() => onChange({ ...task.cardStyle, [face]: id })}>
      <span className="appearance-thumb" aria-hidden="true">
        {css ? <BackgroundArt css={css} /> : id === 'default' && face === 'back' ?
          <span className="appearance-lines" /> : <TaskLandscape task={{ id: task.id, cardStyle: { front: id } }} />}
      </span>
      <span>{name}</span>
    </button>
  }
  return <div className="card-appearance">
    {preview}
    <button type="button" className="appearance-open" disabled={disabled} aria-haspopup="dialog" aria-label="选择卡面样式"
      onClick={() => { refresh(); setOpen(true) }}>
      <span>选择卡面样式</span>正面 · {label('front')}　背面 · {label('back')}
    </button>
    {open && createPortal(<dialog ref={dialog} className="appearance-picker" aria-label="选择卡面样式"
      onCancel={event => { event.preventDefault(); setOpen(false) }}>
      <header><h2>选择卡面样式</h2><NierButton variant="primary" onClick={() => setOpen(false)}>完成</NierButton></header>
      <div className="appearance-body">
        <div className="appearance-preview">
          <div role="group" aria-label="预览卡面">
            {(['front', 'back'] as const).map(side => <NierButton key={side} aria-pressed={face === side}
              onClick={() => setFace(side)}>{faces[side]}</NierButton>)}
          </div>
          {preview}
          <p aria-live="polite">{faces[face]} · {label(face)}</p>
          {!task.id && face === 'front' && selected === 'default' && <p>保存后按 Task ID 分配景观。</p>}
        </div>
        <div className="appearance-options">
          <h3>内置景观</h3>
          <div className="appearance-grid">{choices.map(([id, name]) => option(id, name))}</div>
          <div className="appearance-library">
            <h3>自定义背景</h3>
            <NierButton variant="quiet" disabled={loading} onClick={refresh}>刷新背景库</NierButton>
          </div>
          {loading && <p role="status">正在读取背景库……</p>}
          {issues.map((issue, index) => <p role="alert" key={index}>{issue}</p>)}
          {!backgrounds.size && !loading && !issues.length && <p>暂无自定义背景。</p>}
          <div className="appearance-grid">{Array.from(backgrounds.values(), entry => option(entry.id, entry.name, entry.css))}</div>
        </div>
      </div>
    </dialog>, document.body)}
  </div>
}
