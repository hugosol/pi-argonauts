import { useState, type ReactNode } from 'react'
import type { Behavior } from '../../controllers/behaviorController'
import { EditableTitle } from '../../app/EditableTitle'
import { NierButton } from '../../app/NierButton'

type Props = {
  behavior: Behavior
  target: ReactNode
  groupControl: ReactNode
  actions: ReactNode
  active: boolean
  disabled: boolean
  onToggleVisibility: () => Promise<void>
  onRename: (name: string) => Promise<void>
}

export function BehaviorPreview({ behavior, target, groupControl, actions, active, disabled, onToggleVisibility, onRename }: Props) {
  const [raw, setRaw] = useState(false)
  function field(key: 'when' | 'description' | 'input_rule' | 'output_rule') {
    return <div className="behavior-field">
      <h4>{key}</h4>
      <section aria-label={key}><pre className="scheduler-text scheduler-prose">{behavior[key]}</pre></section>
      {!behavior[key] && <p role="status">当前 {key}：空文本</p>}
    </div>
  }

  return <>
    <div className="behavior-identity">
      <EditableTitle value={behavior.name} label="Behavior 名称" heading="h3" className="scheduler-text" active={active} disabled={disabled} onSave={onRename} />
      <p className="scheduler-filename scheduler-reference">{behavior.id}</p>
    </div>
    <div className="behavior-metadata">
      {target}
      <div className="behavior-group">{groupControl}<span>{behavior.group ?? '未分组'}</span></div>
      <button type="button" className="scheduler-behavior-visibility" aria-pressed={behavior.visible} disabled={disabled || !active}
        title={`visible: ${behavior.visible} · 点击切换并保存`} onClick={() => void onToggleVisibility()}>
        <span className="scheduler-behavior-visibility-square" aria-hidden="true" />对 chief 可见（visible）<span aria-hidden="true">{String(behavior.visible)}</span>
      </button>
    </div>
    {raw ? <pre className="behavior-raw" aria-label="Behavior 原始定义">{JSON.stringify(behavior, null, 2)}</pre> : <div className="behavior-fields">
      <div>{field('when')}{field('input_rule')}{field('output_rule')}</div>
      {field('description')}
    </div>}
    <div className="behavior-preview-actions work-actions">
      <NierButton variant="quiet" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? '返回能力说明' : '查看 JSON'}</NierButton>
      {actions}
    </div>
  </>
}
