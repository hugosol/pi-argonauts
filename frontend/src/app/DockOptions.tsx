import type { DockRegistration } from '../controllers/dockController'
import { LaunchPicker } from '../agents/LaunchPicker'

type Props = {
  docks: readonly DockRegistration[] | null
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  prefilled?: boolean
  id?: string
  label: string
  empty?: string
  missing?: string
  showPath?: boolean
  invalid?: boolean
  required?: boolean
  title?: string
}

export function DockOptions({ docks, value, onChange, disabled = false, prefilled = false, ...field }: Props) {
  return <LaunchPicker kind="dock" items={docks} value={value} onChange={onChange} disabled={disabled}
    prefilled={prefilled} field={{ empty: '请选择已登记 Dock', missing: '（不可用）', ...field }} />
}
