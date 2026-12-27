import { useState } from 'react'

/** Only explicit choices persist; a route can temporarily override the displayed value. */
export function useBooleanPreference(key: string) {
  const [value, setValue] = useState(() => {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
  })
  function save(next: boolean) {
    setValue(next)
    try { localStorage.setItem(key, String(next)) } catch { /* Keep the in-page preference. */ }
  }
  return [value, save] as const
}
