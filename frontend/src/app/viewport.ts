import { useSyncExternalStore } from 'react'

// Component sizing and touch-target queries are independent of the page layout.
const MOBILE_QUERY = '(max-width: 900px)'
let media: MediaQueryList | undefined
const listeners = new Set<() => void>()

function isMobile() {
  media ??= window.matchMedia?.(MOBILE_QUERY)
  return media?.matches ?? false
}

function notifyAll() {
  for (const notify of listeners) notify()
}

function subscribe(notify: () => void) {
  if (!listeners.size) media?.addEventListener('change', notifyAll)
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      media?.removeEventListener('change', notifyAll)
      media = undefined
    }
  }
}

// Register CSS first so layout effects always measure the matching stylesheet.
export function bindViewport() {
  const sync = () => { document.documentElement.dataset.viewport = isMobile() ? 'mobile' : 'desktop' }
  sync()
  return subscribe(sync)
}

export function useIsMobile() {
  return useSyncExternalStore(subscribe, isMobile)
}

/** Follow the unzoomed visual viewport without reflowing content on pinch zoom. */
export function observeVisualViewport(element: HTMLElement, prefix: string, onResize: (height: number) => void) {
  const viewport = window.visualViewport
  if (!viewport) return
  let frame: number | undefined
  let settled: number | undefined
  let height = 0
  let top = 0
  let layoutHeight = 0
  const update = () => {
    frame = undefined
    if (viewport.scale !== 1 || viewport.height <= 0) return
    const resized = height !== viewport.height || layoutHeight !== window.innerHeight
    if (height !== viewport.height) {
      height = viewport.height
      element.style.setProperty(`--${prefix}-height`, height + 'px')
    }
    if (top !== viewport.offsetTop) {
      top = viewport.offsetTop
      element.style.setProperty(`--${prefix}-top`, top + 'px')
    }
    if (resized) {
      layoutHeight = window.innerHeight
      onResize(height)
    }
  }
  const schedule = () => { frame ??= requestAnimationFrame(update) }
  const keyboardChanged = (event: FocusEvent) => {
    if (!(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) return
    // WebKit may finish updating the viewport after the last keyboard event.
    schedule()
    window.clearTimeout(settled)
    settled = window.setTimeout(schedule, 500)
  }
  update()
  viewport.addEventListener('resize', schedule)
  viewport.addEventListener('scroll', schedule)
  window.addEventListener('resize', schedule)
  window.addEventListener('pageshow', schedule)
  element.addEventListener('focusin', keyboardChanged)
  element.addEventListener('focusout', keyboardChanged)
  return () => {
    viewport.removeEventListener('resize', schedule)
    viewport.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    window.removeEventListener('pageshow', schedule)
    element.removeEventListener('focusin', keyboardChanged)
    element.removeEventListener('focusout', keyboardChanged)
    if (frame !== undefined) cancelAnimationFrame(frame)
    window.clearTimeout(settled)
    element.style.removeProperty(`--${prefix}-height`)
    element.style.removeProperty(`--${prefix}-top`)
  }
}
