import { useEffect, useState } from 'react'

const suitesChanged = 'herdr-suites-changed'

export function announceSuiteChange() {
  window.dispatchEvent(new Event(suitesChanged))
}

// A save or reload can finish after the user has opened another page.
export function useSuiteRefresh(active: boolean) {
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!active) return
    const changed = () => setRevision(value => value + 1)
    window.addEventListener(suitesChanged, changed)
    return () => window.removeEventListener(suitesChanged, changed)
  }, [active])
  return revision
}
