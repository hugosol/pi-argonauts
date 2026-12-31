import { useIsMobile } from '../app/viewport'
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

const pixelPatterns: Record<DockStyle, string> = {
  diamond: 'M4 0h2v1h1v1h1v1h1v1h1v2H9v1H8v1H7v1H6v1H4V9H3V8H2V7H1V6H0V4h1V3h1V2h1V1h1ZM4 1v1H3v1H2v1H1v2h1v1h1v1h1v1h2V8h1V7h1V6h1V4H8V3H7V2H6V1ZM4 3h2v1h1v2H6v1H4V6H3V4h1Z',
  chevron: 'M4 1h2v1h2v1h1v2H8V4H6V3H4v1H2v1H1V3h1V2h2ZM4 5h2v1h2v1h1v2H8V8H6V7H4v1H2v1H1V7h1V6h2Z',
  ring: 'M4 0h2v1h2v1h1v2h1v2H9v2H8v1H6v1H4V9H2V8H1V6H0V4h1V2h1V1h2ZM3 2h4v1h1v4H7v1H3V7H2V3h1ZM4 3h2v4H4Z',
  corners: 'M0 0h3v1H1v2H0ZM7 0h3v3H9V1H7ZM0 7h1v2h2v1H0ZM9 7h1v3H7V9h2ZM4 2h2v1h1v1h1v2H7v1H6v1H4V7H3V6H2V4h1V3h1ZM4 4h2v2H4Z',
  checker: 'M1 1h3v3H1ZM7 1h2v3H7ZM4 4h3v3H4ZM1 7h3v2H1ZM7 7h2v2H7Z',
}

export function GroupMark({ style }: { style?: DockStyle }) {
  const mobile = useIsMobile()
  const marks = mobile ? pixelPatterns : patterns
  const ungrouped = mobile ? 'M0 4h3v2H0ZM4 4h2v2H4ZM7 4h3v2H7Z' : 'M4 11h12v2H4Zm20 0h12v2H24Zm-6-1h4v4h-4Z'
  return <svg className="dock-emblem" viewBox={mobile ? '0 0 10 10' : '0 0 40 24'} aria-hidden="true" focusable="false">
    <path fill="currentColor" fillRule="evenodd" d={style ? marks[style] : ungrouped} />
  </svg>
}

type DockKind = 'git' | 'worktree' | 'folder' | 'unknown'

export function dockKind(summary?: DockSummary): DockKind {
  if (!summary || summary.error) return 'unknown'
  return summary.linkedWorktree ? 'worktree' : summary.repository ? 'git' : 'folder'
}

function PixelFlag({ kind }: { kind: DockKind }) {
  return <svg className="dock-type dock-flag" data-kind={kind} viewBox="0 0 20 22" aria-hidden="true" focusable="false">
    {/* Isometric foot, shaft and gilt spearhead stay planted while the two cloth panels ripple. */}
    <path d="M5 17h5v1h2v1h1v1h-2v1H9v1H6v-1H4v-1H2v-1h1v-1h2Z" />
    <path fill="var(--flag-brass)" d="M5 18h5v1h1v1H9v1H6v-1H4v-1h1Z" />
    <path d="M7 0h1v1h1v1h1v2H9v15H8v1H7v-1H6V4H5V2h1V1h1Z" />
    <path fill="var(--flag-steel)" d="M7 7h1v4H7ZM7 14h1v4H7Z" />
    <path fill="var(--flag-gold)" d="M7 1h1v1h1v2H6V2h1ZM7 5h1v1H7ZM7 12h1v1H7Z" />
    <path fill="var(--flag-glint)" d="M7 2h1v1H7ZM6 3h1v1H6Z" />
    <g className="dock-flag__cloth">
      <path d="M9 4h5v9H9Z" />
      <path fill="var(--flag-fabric)" d="M9 5h5v7H9Z" />
      <path fill="var(--flag-light)" d="M10 5h4v1h-4Z" />
      <path fill="var(--flag-fold)" d="M9 5h1v4h1v1h1v1h2v1H9Z" />
      {(kind === 'worktree' || kind === 'folder') && <path fill="var(--flag-crest)" d="M11 7h1v1h1v1h-1v1h-1V9h-1V8h1Z" />}
    </g>
    <g className="dock-flag__fly">
      {kind === 'worktree' ? <>
        <path d="M14 4h5v1h-1v1h-1v1h-1v1h-1v1h1v1h1v1h1v1h1v1h-5Z" />
        <path fill="var(--flag-fabric)" d="M14 5h3v1h-1v1h-1v1h-1ZM14 9h1v1h1v1h1v1h-3Z" />
        <path fill="var(--flag-light)" d="M14 5h3v1h-3Z" />
        <path fill="var(--flag-fold)" d="M14 11h3v1h-3Z" />
      </> : kind === 'unknown' ? <path d="M14 4h1v9h-1Z" /> : <>
        <path d="M14 4h3v9h-3Z" />
        <path fill="var(--flag-fabric)" d="M14 5h2v7h-2Z" />
        <path fill="var(--flag-light)" d="M14 5h2v1h-2Z" />
        <path fill="var(--flag-fold)" d="M15 9h1v3h-2v-1h1Z" />
      </>}
    </g>
  </svg>
}

export function DockIcon({ summary }: { summary?: DockSummary }) {
  const kind = dockKind(summary)
  if (useIsMobile()) return <PixelFlag kind={kind} />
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
