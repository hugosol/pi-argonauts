import { BookOpen, Ellipsis, FileCode2, ListTree, Quote } from 'lucide-react'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CopyButton } from '../agents/CopyButton'
import { NierButton } from '../app/NierButton'
import { useMobileBack } from '../app/useMobileBack'

export type QuoteText = (text: string) => void

type Actions = { text: string; raw: boolean; toggle: () => void; quote: QuoteText }

function Buttons({ text, raw, toggle, quote }: Actions) {
  const Mode = raw ? BookOpen : FileCode2
  return <>
    <CopyButton label="复制" className="reader-copy" read={() => text} />
    <NierButton variant="quiet" onClick={toggle} aria-pressed={raw}>
      <Mode size={15} aria-hidden="true" />{raw ? '渲染' : '原文'}
    </NierButton>
    <NierButton variant="quiet" onClick={() => quote(text)}><Quote size={14} aria-hidden="true" />引用</NierButton>
  </>
}

export function MessageActions({ mobile, ...actions }: Actions & { mobile: boolean }) {
  if (!mobile) return <footer className="reader-actions"><Buttons {...actions} /></footer>
  return <MobileActions {...actions} />
}

function MobileActions(actions: Actions) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useMobileBack(open, close)
  useEffect(() => {
    if (!open) return
    const group = trigger.current!.parentElement!
    group.querySelector<HTMLButtonElement>('.reader-copy')!.focus({ preventScroll: true })
    function outside(event: Event) {
      if (!group.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  return <div className="reader-message-options" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); close() }
  }}>
    <NierButton variant="quiet" ref={trigger} aria-label="消息操作" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <Ellipsis size={20} aria-hidden="true" />
    </NierButton>
    {open && <div className="reader-actions" id={id} role="group" aria-label="消息选项">
      <Buttons {...actions} toggle={() => { close(); actions.toggle() }}
        quote={text => { setOpen(false); actions.quote(text) }} />
    </div>}
  </div>
}

// Use the rendered headings, not a second Markdown parser: fenced examples and footnotes aren't chapters.
export function Outline({ body, text, id, expanded }: {
  body: RefObject<HTMLDivElement | null>; text: string; id: string; expanded?: Set<string>
}) {
  const [chapters, setChapters] = useState<HTMLElement[]>([])
  const menu = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const root = body.current!
    function update() {
      const headings = root.querySelectorAll<HTMLElement>('.console-markdown > :is(h1,h2,h3,h4,h5,h6)')
      if (headings.length >= 3) setChapters(Array.from(headings))
      else setChapters(current => current.length ? [] : current)
    }
    update()
    // Mermaid validation may add a second Markdown fragment after the first render.
    if (!/(?:```|~~~)[ \t]*mermaid\b/i.test(text)) return
    const observer = new MutationObserver(update)
    observer.observe(root, { childList: true })
    return () => observer.disconnect()
  }, [body, text])
  if (!chapters.length) return null
  return <details ref={menu} className="reader-outline" open={expanded?.has(id)} onToggle={event => {
    if (event.currentTarget.open) expanded?.add(id)
    else expanded?.delete(id)
  }}>
    <summary><ListTree size={15} aria-hidden="true" />目录 · {chapters.length}</summary>
    {chapters.map((heading, index) => <button type="button" key={index}
      style={{ paddingInlineStart: `${Number(heading.tagName[1]) * 12}px` }} onClick={() => {
        menu.current!.open = false
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ block: 'start' })
      }}>{heading.textContent}</button>)}
  </details>
}

type SelectionBox = { text: string; left: number; top: number }

export function SelectionActions({ viewport, quote }: { viewport: RefObject<HTMLDivElement | null>; quote: QuoteText }) {
  const [selection, setSelection] = useState<SelectionBox | null>(null)
  useEffect(() => {
    const region = viewport.current!
    function update() {
      const selected = window.getSelection()
      const range = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null
      const start = range?.startContainer.parentElement?.closest('.reader-body')
      if (!range || !start || !region.contains(start) || !start.contains(range.endContainer)) {
        setSelection(null)
        return
      }
      const text = selected!.toString()
      const rect = range.getBoundingClientRect()
      const bounds = region.getBoundingClientRect()
      if (!text.trim() || rect.bottom < bounds.top || rect.top > bounds.bottom) {
        setSelection(null)
        return
      }
      setSelection({ text, left: Math.max(88, Math.min(innerWidth - 88, rect.left + rect.width / 2)),
        top: rect.top > bounds.top + 54 ? rect.top - 52 : Math.min(rect.bottom + 6, bounds.bottom - 48) })
    }
    function dismiss() { setSelection(null) }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') dismiss() }
    document.addEventListener('selectionchange', update)
    document.addEventListener('keydown', escape)
    region.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('keydown', escape)
      region.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [viewport])
  if (!selection) return null
  const { left, top, text } = selection
  return createPortal(<div className="reader-selection" role="group" aria-label="选中文字" style={{ left, top }}
    onMouseDown={event => event.preventDefault()}>
    <CopyButton className="reader-copy" label="复制" read={() => text} />
    <NierButton variant="quiet" onClick={() => {
      window.getSelection()?.removeAllRanges()
      setSelection(null)
      quote(text)
    }}><Quote size={14} aria-hidden="true" />引用</NierButton>
  </div>, document.body)
}
