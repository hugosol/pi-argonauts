import type { ReactNode } from 'react'
import './view-tabs.css'

/** The page still owns selection, including any guard that can veto leaving a view. */
export function ViewTabs({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <div role="tablist" aria-label={label} className={className ? `view-tabs ${className}` : 'view-tabs'}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled):not([aria-disabled="true"])'))
      const index = tabs.indexOf(event.target as HTMLButtonElement)
      if (index < 0) return
      event.preventDefault()
      event.stopPropagation()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      const target = tabs[next]
      target.focus()
      if (target.getAttribute('aria-selected') !== 'true') target.click()
    }}>{children}</div>
}
