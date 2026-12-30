import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { NierButton } from '../app/NierButton'

type Props = { title: string; onClose: () => void; children: ReactNode }

export function SuiteDialog({ title, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  return <dialog ref={dialog} className="dock-dialog nier-dialog suite-dialog"
    aria-label={title} onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="work-actions">
      <h2>{title}</h2>
      <NierButton variant="quiet" onClick={onClose}>关闭</NierButton>
    </header>
    <div className="suite-dialog-content">{children}</div>
  </dialog>
}
