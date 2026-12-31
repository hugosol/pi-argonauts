import type { DockStyle } from '../controllers/dockController'
import type { DockSummary } from '../controllers/dockGitController'
import './dock-art.css'

const patterns: Record<DockStyle, string> = {
  diamond: 'M0 11h8L20 0l12 11h8v2h-8L20 24 8 13H0ZM9 12l11 9 11-9-11-9Zm5 0 6-5 6 5-6 5Z',
  chevron: 'M0 5h10l10 8 10-8h10v2h-9L20 16 9 7H0Zm0 7h10l10 8 10-8h10v2h-9L20 23 9 14H0ZM15 5l5-5 5 5-5 5Z',
  ring: 'M19 0h2v3a9 9 0 0 1 8 8h10v2H29a9 9 0 0 1-8 8v3h-2v-3a9 9 0 0 1-8-8H1v-2h10a9 9 0 0 1 8-8Zm1 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 1 3 6-3 6-3-6Z',
  corners: 'M1 2h10v2H3v5H1Zm38 0H29v2h8v5h2ZM1 22h10v-2H3v-5H1Zm38 0H29v-2h8v-5h2ZM10 12 20 2l10 10-10 10Zm3 0 7 7 7-7-7-7Zm5-2h4v4h-4Z',
  checker: 'M2 4h8v8H2Zm8 8h8v8h-8ZM18 4h8v8h-8Zm8 8h8v8h-8Zm8-5h5v5h-5Z',
}

export function GroupMark({ style }: { style?: DockStyle }) {
  return <svg className="dock-emblem" viewBox="0 0 40 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" fillRule="evenodd" d={style ? patterns[style] : 'M4 11h12v2H4Zm20 0h12v2H24Zm-6-1h4v4h-4Z'} />
  </svg>
}

export function dockKind(summary?: DockSummary) {
  if (!summary || summary.error) return 'unknown'
  return summary.linkedWorktree ? 'worktree' : summary.repository ? 'git' : 'folder'
}

export function DockIcon({ summary }: { summary?: DockSummary }) {
  const kind = dockKind(summary)
  return <svg className="dock-type" data-kind={kind} viewBox="0 0 32 32" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" fill="none" aria-hidden="true" focusable="false">
    {kind === 'worktree' && <path d="M6 6V3h10l3 3h11v17" />}
    <path d="M2 8h10l3 3h12v16H2z" fill="currentColor" fillOpacity=".09" />
    {kind === 'folder' && <path d="M2 14h25" />}
    {kind === 'unknown' && <path d="M9 19h11" strokeDasharray="2 2" />}
    {(kind === 'git' || kind === 'worktree') && <>
      <path d="M10 15v8m0-3c6 0 9 0 9-5" />
      <path strokeWidth="4" strokeLinecap="round" d="M10 15h.01M10 23h.01M19 15h.01" />
    </>}
  </svg>
}
