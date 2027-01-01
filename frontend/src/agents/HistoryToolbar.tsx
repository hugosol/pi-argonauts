import { useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import type { HistoryQuery, HistoryTag } from '../controllers/agentController'
import { TagInput, toggleTag } from './HistoryTags'
import { NierButton } from '../app/NierButton'
import './history.css'

type Pagination = {
  panel: RefObject<HTMLElement | null>
  page: number
  totalPages: number
  total: number
  navigate: (page: number) => void
}

type Search = Omit<ComponentProps<typeof TagInput>, 'mode' | 'onDelete' | 'disabled'>

export function useHistorySearch<T extends HistoryQuery>(selection: T, navigate: (next: T) => void) {
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  // Keep suggestions available while a keyword change replaces the visible page.
  const [library, setLibrary] = useState<HistoryTag[]>([])
  function select(tags: string[], value: string) {
    setQuery(value)
    navigate({ ...selection, tags, page: 1, q: value.trim() })
  }
  return {
    keyword: query.trim(), composing, setComposing, library, setLibrary,
    toggle: (name: string) => select(toggleTag(selection.tags, name), query),
    search: {
      library, selected: selection.tags, value: query, onChange: setQuery, onSelect: select,
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: (value: string) => { setQuery(value); setComposing(false) },
    },
  }
}

export function HistoryToolbar({ search, children, count, pagination }: {
  search: Search
  children?: ReactNode
  count?: string
  pagination?: Pagination
}) {
  return <div className="history-toolbar">
    <div className="history-search">
      <span>{search.label}</span>
      <TagInput mode="search" {...search} />
    </div>
    {children}
    {count && <p role="status">{count}</p>}
    {pagination && <HistoryPagination {...pagination} position="top" />}
  </div>
}

export function HistoryPagination({ panel, page, totalPages, total, navigate, position }: Pagination & { position: 'top' | 'bottom' }) {
  const bottom = position === 'bottom'
  if (bottom && totalPages <= 1) return null

  function go(target: number) {
    // The panel stays mounted even while Agent replaces its rows with the loading state.
    panel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView?.({ block: 'start' })
    navigate(target)
  }

  return <nav className="history-pagination" aria-label={bottom ? '历史分页（底部）' : '历史分页（顶部）'}>
    <p aria-live={bottom ? undefined : 'polite'}>第 {page} / {totalPages} 页 · 共 {total} 条</p>
    <div className="history-pagination__controls">
      <NierButton disabled={page === 1} onClick={() => go(1)}>首页</NierButton>
      <NierButton disabled={page === 1} onClick={() => go(page - 1)}>上一页</NierButton>
      <NierButton disabled={page === totalPages} onClick={() => go(page + 1)}>下一页</NierButton>
      <NierButton disabled={page === totalPages} onClick={() => go(totalPages)}>末页</NierButton>
    </div>
  </nav>
}
