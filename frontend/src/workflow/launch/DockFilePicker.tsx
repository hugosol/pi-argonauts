import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DockOptions } from '../../app/DockOptions'
import { fetchDirectory, type BrowseResult, type DirectoryListing } from '../../controllers/dockBrowserController'
import type { DockRegistration } from '../../controllers/dockController'

type Props = {
  id: string
  docks: DockRegistration[]
  dockId: string
  relative: boolean
  onSelect: (path: string) => void
}

export function dockFilePath(root: string, path: string) {
  const separator = root.includes('\\') ? '\\' : '/'
  return root.replace(/[\\/]$/, '') + separator + path.replaceAll('/', separator)
}

export function DockFilePicker({ id, docks, dockId, relative, onSelect }: Props) {
  const [selected, setSelected] = useState(dockId)
  const [location, setLocation] = useState<{ root?: string; folder: string } | null>(null)
  const root = docks.find(dock => dock.id === selected)?.path
  const trigger = useRef<HTMLButtonElement>(null)
  const browser = useRef<HTMLDivElement>(null)
  const breadcrumb = useRef<HTMLParagraphElement>(null)
  const open = location !== null
  const wasOpen = useRef(false)
  const focusPath = useRef(false)

  useLayoutEffect(() => {
    if (focusPath.current) breadcrumb.current?.focus()
    else if (open && !wasOpen.current) browser.current?.querySelector('button')?.focus()
    else if (!open && wasOpen.current) trigger.current?.focus()
    wasOpen.current = open
    focusPath.current = false
  }, [location])

  function navigate(folder: string) {
    focusPath.current = true
    setLocation({ root, folder })
  }

  if (!location) return <button type="button" ref={trigger} className="dock-file-open" disabled={relative ? !root : !docks.length}
    onClick={() => setLocation({ root, folder: '' })} aria-label={`选择文件 ${id}`}>选择文件{relative && ` ${id}`}</button>
  const { folder } = location
  return <div ref={browser} className="dock-file-picker" role="group" aria-label={`选择文件 ${id}`}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setLocation(null)
    }}>
    {!relative && <DockOptions label="浏览 Dock" docks={docks} showPath value={selected}
      onChange={value => {
        setSelected(value)
        setLocation({ root: docks.find(dock => dock.id === value)?.path, folder: '' })
      }} />}
    <div className="dock-file-actions">
      <button type="button" onClick={() => setLocation(null)}>取消选择</button>
      {root && root === location.root && folder && <button type="button" onClick={() => navigate(folder.substring(0, folder.lastIndexOf('/')))}>上级目录</button>}
    </div>
    {selected && !root && <p role="alert">Dock「{selected}」不可用，请重新选择。</p>}
    {root && (root !== location.root ? <>
      <p role="alert">Dock「{selected}」的目录已变更，请确认新位置：{root}</p>
      <button type="button" onClick={() => navigate('')}>从新目录开始浏览</button>
    </> : <>
      <p ref={breadcrumb} tabIndex={-1} aria-live="polite">{folder ? dockFilePath(root, folder) : root}</p>
      <Directory key={`${root}\n${folder}`} root={root} folder={folder} onOpen={navigate} onSelect={path => {
        onSelect(relative ? path : dockFilePath(root, path))
        setLocation(null)
      }} />
    </>)}
  </div>
}

function Directory({ root, folder, onOpen, onSelect }: {
  root: string; folder: string; onOpen: (folder: string) => void; onSelect: (path: string) => void
}) {
  const [listing, setListing] = useState<BrowseResult<DirectoryListing>>()
  useEffect(() => {
    void fetchDirectory(root, folder).then(setListing)
  }, [folder, root])

  if (!listing) return <p role="status">正在读取目录……</p>
  if (listing.kind !== 'ok') return <p role="alert">{listing.kind === 'rejected' ? listing.message : '无法读取目录。'}</p>
  if (!listing.value.entries.length) return <p>空目录</p>
  return <ul>{listing.value.entries.map(entry => <li key={entry.path}>
    <button type="button" disabled={entry.kind === 'link'} title={entry.linkReason}
      onClick={() => entry.kind === 'directory' ? onOpen(entry.path) : onSelect(entry.path)}>
      {entry.name}{entry.kind === 'directory' && '/'}
    </button>
  </li>)}</ul>
}
