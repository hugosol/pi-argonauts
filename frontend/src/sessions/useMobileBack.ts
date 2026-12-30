import { useEffectEvent, useLayoutEffect } from 'react'
import { flushSync } from 'react-dom'

// One same-URL entry covers the entire stack, including a keyboard above a sheet.
// Closing a child or switching questions must not add a trail of dead Back steps.
const layers = new Set<() => void>()
let keyboardLayer: (() => void) | undefined
let armed = false
let removing = false

function syncHistory() {
  if (removing) return
  if (layers.size && !armed) {
    window.history.pushState({ ...window.history.state, viewerOverlay: true }, '')
    window.addEventListener('popstate', onBack)
    armed = true
  } else if (!layers.size && armed) {
    if (window.history.state?.viewerOverlay) {
      removing = true
      window.history.back()
    } else disarm()
  }
}

function disarm() {
  armed = false
  removing = false
  window.removeEventListener('popstate', onBack)
}

function onBack() {
  const userBack = !removing
  disarm()
  if (userBack) {
    const dismiss = keyboardLayer ?? Array.from(layers).at(-1)
    if (dismiss) flushSync(dismiss)
  }
  syncHistory()
}

export function useMobileBack(active: boolean, close: () => void, keyboard = false) {
  const dismiss = useEffectEvent(close)
  useLayoutEffect(() => {
    if (!active) return
    const layer = () => dismiss()
    layers.add(layer)
    if (keyboard) keyboardLayer = layer
    queueMicrotask(syncHistory)
    return () => {
      layers.delete(layer)
      if (keyboard) keyboardLayer = undefined
      queueMicrotask(syncHistory)
    }
  }, [active, keyboard])
}
