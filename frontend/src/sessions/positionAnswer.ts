const gap = 12
const duration = 250

/** One scroll owner per focused answer. Leaving the question cancels any unfinished movement. */
export function positionAnswer(title: HTMLElement, input: HTMLTextAreaElement) {
  const viewport = title.closest<HTMLElement>('.session-reader-messages')!
  const editor = input.parentElement!
  let frame: number | undefined

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }

  function align(entering: boolean) {
    const bounds = viewport.getBoundingClientRect()
    const bottom = editor.getBoundingClientRect().bottom
    if (bottom <= bounds.bottom && (!entering || title.getBoundingClientRect().top >= bounds.top)) return

    const start = viewport.scrollTop
    const target = start + input.getBoundingClientRect().bottom - bounds.bottom + gap
    const distance = Math.max(0, Math.min(target, viewport.scrollHeight - viewport.clientHeight)) - start
    if (Math.abs(distance) < 1) return
    if (!entering || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      viewport.scrollTop = start + distance
      return
    }
    const began = performance.now()
    function tick(now: number) {
      const progress = Math.min(1, Math.max(0, (now - began) / duration))
      viewport.scrollTop = start + distance * (1 - (1 - progress) ** 3)
      frame = progress < 1 ? requestAnimationFrame(tick) : undefined
    }
    frame = requestAnimationFrame(tick)
  }

  align(true)
  let height = input.offsetHeight
  let available = viewport.clientHeight
  const observer = new ResizeObserver(() => {
    const nextHeight = input.offsetHeight
    const nextAvailable = viewport.clientHeight
    if (nextHeight === height && nextAvailable === available) return
    const needsSpace = nextHeight > height || nextAvailable < available
    height = nextHeight
    available = nextAvailable
    const moving = frame !== undefined
    stop()
    if (moving || needsSpace) align(moving)
  })
  observer.observe(input)
  observer.observe(viewport)
  const interruptions = ['wheel', 'touchstart', 'pointerdown']
  for (const type of interruptions) viewport.addEventListener(type, stop, { passive: true })
  return () => {
    stop()
    observer.disconnect()
    for (const type of interruptions) viewport.removeEventListener(type, stop)
  }
}
