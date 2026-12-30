import { useLayoutEffect, type RefObject } from 'react'

const nativeSizing = globalThis.CSS?.supports?.('field-sizing', 'content')

function fitReply(field: HTMLTextAreaElement) {
  field.style.height = 'auto'
  field.style.height = (field.scrollHeight + field.offsetHeight - field.clientHeight) + 'px'
}

export function useReplyHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string, disabled = false) {
  useLayoutEffect(() => {
    if (!disabled && !nativeSizing) fitReply(ref.current!)
  }, [disabled, ref, text])
  useLayoutEffect(() => {
    if (disabled || nativeSizing) return
    const field = ref.current!
    let width = field.offsetWidth
    const observer = new ResizeObserver(() => {
      if (width === field.offsetWidth) return
      width = field.offsetWidth
      fitReply(field)
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [disabled, ref])
}
