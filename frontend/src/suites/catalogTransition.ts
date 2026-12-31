import { flushSync } from 'react-dom'

export function inspectTransition(mobile: boolean, change: () => void) {
  if (mobile || !document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    change()
  } else {
    document.startViewTransition(() => flushSync(change))
  }
}
