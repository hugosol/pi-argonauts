import type { Capability } from './SuiteCapabilities'

const frame = <g strokeWidth="2.6">
  <path d="M0-52 45-26V26L0 52-45 26V-26Z" opacity=".76" />
  <path d="M0-44 38-22V22L0 44-38 22V-22Z" opacity=".46" strokeWidth="2" />
  <circle r="32" strokeDasharray="2 7" opacity=".58" />
  <path d="M-54 0h14M40 0h14M0-59v13M0 46v13" />
  <path d="M0-56 4-51 0-46-4-51ZM0 56 4 51 0 46-4 51Z" fill="currentColor" />
  <path className="suite-etch" d="M-51-13V-30L-34-40M51-13V-30L34-40M-51 13V30L-34 40M51 13V30L34 40" />
</g>

const emblems = {
  skills: <>
    <path d="M-23-15Q-11-18 0-10Q11-18 23-15V19Q11 16 0 24Q-11 16-23 19ZM-18-10V13Q-10 13-2 18V-5Q-10-11-18-10ZM18-10Q10-11 2-5V18Q10 13 18 13Z" />
    <path className="suite-book-star" d="M0-30 3-23 9-21 3-19 0-13-3-19-9-21-3-23Z" />
  </>,
  extensions: <g className="suite-armor">
    <path d="M-21-16-8-24 0-17 8-24 21-16 26-5 16-2 13 10 19 19 0 26-19 19-13 10-16-2-26-5ZM-13-12-8 8 0 11 8 8 13-12 0-7ZM-12 15 0 20 12 15 0 17Z" />
    <path d="M0-4 4 1 0 7-4 1Z" />
  </g>,
  mcp: <>
    <path d="M23-24 19-10-5 11-12 4 9-20ZM16-17 11-15-7 4-5 6 14-12ZM-23 0-13 5-6 12-1 22-11 17-18 10ZM-16 13-12 17-20 25-24 21Z" />
    <path className="suite-glint" d="M-4-12 0-8 3-12 6-9 0-3-7-9Z" fill="var(--nier-raised)" />
  </>,
  lsp: <>
    <path d="M-26 0Q0-38 26 0Q0 38-26 0ZM-18 0Q0 24 18 0Q0-24-18 0Z" />
    <path className="suite-iris" d="M9 0A9 9 0 1 1-9 0 9 9 0 1 1 9 0ZM5-3A3 3 0 1 1-1-3 3 3 0 1 1 5-3Z" />
  </>,
  dap: <>
    <path d="M20-5A20 20 0 1 1-20-5 20 20 0 1 1 20-5ZM15-5A15 15 0 1 1-15-5 15 15 0 1 1 15-5ZM-8 14H8L19 21V24H-19V21Z" />
    <path className="suite-crystal" d="M0-18 3-8 13-5 3-2 0 8-3-2-13-5-3-8Z" />
  </>,
  prompts: <g className="suite-scroll">
    <path d="M-11-23H15Q24-23 24-10H15V14Q15 23 6 23H-15Q-24 23-24 10H-17V-16Q-17-23-11-23ZM-9-18Q-12-18-12-15V10H2Q2 18 6 18Q10 18 10 14V-14L11-18ZM-18 14Q-17 18-14 18H-2L-3 14Z" />
    <path d="M-8-11H6V-8H-8ZM-8-4H3V-1H-8Z" />
  </g>,
}

export function SuiteCrest({ kind }: { kind: Capability }) {
  return <svg className="suite-crest" style={{ viewTransitionName: `suite-crest-${kind}` }} viewBox="-54 -60 108 120" aria-hidden="true" fill="none" stroke="currentColor">
    {frame}
    <g fill="currentColor" fillRule="evenodd" stroke="none">{emblems[kind]}</g>
  </svg>
}

const inlay = <svg className="suite-corner" width="51" height="36" aria-hidden="true" stroke="currentColor" fill="none">
  <path d="M1 36V12.5L12.5 1H51" strokeWidth="2" />
  <path d="M7.5 32V15.5L15.5 7.5H46" opacity=".66" />
</svg>
const bracket = <svg className="suite-corner" width="25" height="25" aria-hidden="true" stroke="currentColor" fill="none">
  <path d="M1 25V1H25" strokeWidth="2" />
  <path d="M5.5 17V5.5H17" opacity=".68" />
</svg>

export function SuiteCorners({ kind }: { kind: Capability }) {
  if (kind === 'skills' || kind === 'extensions') return <>{inlay}{inlay}</>
  if (kind === 'mcp') return <>{bracket}{bracket}{bracket}{bracket}</>
  return null
}
