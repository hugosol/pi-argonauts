import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronLeft, Ellipsis } from 'lucide-react'
import { NierButton } from './NierButton'
import { MobileSheet } from './MobileSheet'
import './mobile-header.css'

// Inactive panels stay mounted to retain edits, but must never publish their actions.
// Standalone pages (notably config-only mode) have no app shell.
export const MobileHeaderSlot = createContext<HTMLElement | null | undefined>(undefined)

type Control = { label: string; onClick: () => void; disabled?: boolean }
type Props = {
  title: string
  back?: Control
  switcher?: Control & { expanded: boolean; icon?: ReactNode }
  primary?: ReactNode
  more?: ReactNode
}

export function MobileHeader(props: Props) {
  const slot = useContext(MobileHeaderSlot)
  if (slot === null) return null
  const content = <HeaderContent {...props} />
  return slot ? createPortal(content, slot) : <header className="mobile-header">{content}</header>
}

function HeaderContent({ title, back, switcher, primary, more }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    {back && <NierButton className="mobile-header-icon" variant="quiet" aria-label={back.label}
      disabled={back.disabled} onClick={back.onClick}><ChevronLeft aria-hidden="true" size={21} /></NierButton>}
    <h1 className="mobile-header-title" aria-label={title} title={title}>
      {switcher ? <NierButton variant="quiet" aria-label={switcher.label} aria-description={title}
        disabled={switcher.disabled} aria-expanded={switcher.expanded} aria-haspopup="dialog" onClick={switcher.onClick}>
        {switcher.icon}<span>{title}</span><ChevronDown aria-hidden="true" size={16} />
      </NierButton> : title}
    </h1>
    {primary}
    {more && <NierButton className="mobile-header-icon" variant="quiet" aria-label="更多操作" aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(true)}><Ellipsis aria-hidden="true" size={22} /></NierButton>}
    {more && open && <MobileSheet title="更多操作" onClose={() => setOpen(false)}>
      <div className="mobile-header-actions" onClick={event => {
        const action = (event.target as Element).closest('button, a')
        if (action && !action.matches(':disabled, [aria-disabled="true"]')) setOpen(false)
      }}>{more}</div>
    </MobileSheet>}
  </>
}
