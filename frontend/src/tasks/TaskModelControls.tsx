import type { TaskInput, TaskOptions, TaskSelection } from '../controllers/taskController'

type Selection = Pick<TaskSelection, 'harness' | 'model' | 'thinking'>

/** Shared by saved Task presets and temporary Agent launch choices. */
export function modelCompatibility(value: Selection, options: TaskOptions) {
  const thinkingOptions = value.model === 'default' ? [] : (options.thinking[value.harness]?.[value.model] ?? [])
  return {
    modelUnavailable: !(value.model in (options.thinking[value.harness] ?? {})),
    thinkingOptions,
    thinkingUnavailable: value.thinking !== 'default' && !thinkingOptions.includes(value.thinking),
  }
}

export function changeTaskModel(value: Selection, model: TaskInput['model'], options: TaskOptions) {
  const supported = model === 'default' ? [] : (options.thinking[value.harness]?.[model] ?? [])
  const retained = value.thinking === 'default' || supported.includes(value.thinking)
  return {
    model,
    thinking: retained ? value.thinking : 'default',
    notice: retained ? null : `当前思考级别「${value.thinking}」不适用于 ${value.harness} / ${model}，已重置为「沿用 Harness 默认值」。`,
  }
}

export function TaskModelControls({ value, options, disabled, prefix, onModel, onThinking, invalidField }: {
  value: Selection
  options: TaskOptions
  disabled: boolean
  prefix: string
  invalidField?: string
  onModel: (model: TaskInput['model']) => void
  onThinking: (thinking: TaskInput['thinking']) => void
}) {
  const { modelUnavailable, thinkingOptions, thinkingUnavailable } = modelCompatibility(value, options)
  const task = prefix === 'task'
  return <>
    <label className="dock-form__label" htmlFor={`${prefix}-model`}>{task ? '模型' : 'model'}</label>
    <select id={`${prefix}-model`} className="dock-form__input dock-form__select" data-testid={`${prefix}-model`}
      title={task ? options.labels?.models?.[value.model] ?? (value.model === 'default' ? '沿用 Harness 默认值' : value.model) : undefined}
      aria-invalid={task && (modelUnavailable || invalidField === 'model') || undefined}
      aria-describedby={invalidField === 'model' ? 'task-form-error' : task && modelUnavailable ? 'task-selection-error' : undefined}
      value={value.model} onChange={event => onModel(event.target.value)} disabled={disabled}>
      {modelUnavailable && <option value={value.model} disabled>{value.model}（不可用）</option>}
      {options.models.filter(model => model in (options.thinking[value.harness] ?? {})).map(model => (
        <option key={model} value={model}>
          {options.labels?.models?.[model] ?? (model === 'default' ? '沿用 Harness 默认值' : model)}
        </option>
      ))}
    </select>
    <label className="dock-form__label" htmlFor={`${prefix}-thinking`}>{task ? '思考级别' : 'thinking'}</label>
    <select id={`${prefix}-thinking`} className="dock-form__input dock-form__select" data-testid={`${prefix}-thinking`}
      title={task ? (value.thinking === 'default' ? '沿用 Harness 默认值' : value.thinking) : undefined}
      aria-invalid={task && (thinkingUnavailable || invalidField === 'thinking') || undefined}
      aria-describedby={invalidField === 'thinking' ? 'task-form-error' : task && thinkingUnavailable ? 'task-selection-error' : undefined}
      value={value.thinking} onChange={event => onThinking(event.target.value)} disabled={disabled}>
      <option value="default">沿用 Harness 默认值</option>
      {thinkingUnavailable && <option value={value.thinking} disabled>{value.thinking}（不可用）</option>}
      {thinkingOptions.map(thinking => <option key={thinking} value={thinking}>{thinking}</option>)}
    </select>
  </>
}
