import type { SessionGroup } from './sessionOrdering'

const engravings = {
  waiting: <>
    <path d="M3 5h22v14H14l-7 5v-5H3z" />
    <path d="M1 10V3h7m12 0h7v7m0 5v6h-7" opacity=".52" />
    <path d="M14 9v4m0 3v.1" strokeWidth="2.5" />
  </>,
  online: <>
    <path d="M11 6V4a3 3 0 0 1 6 0v2M6 9l4-3h8l4 3zM7 9l2 13h10l2-13M9 22l-3 3h16l-3-3M1 14h3m-2-6 2 2m-2 10 2-2m20-4h3m-3-4 2-2m-2 10 2 2" />
    <path d="M14 20c-5 0-3-5-1-6l.5 2c1-1 1.5-3 1-5 3 3 5 9-.5 9Z" stroke="none" fill="currentColor" />
  </>,
  offline: <>
    <path d="M3 7h22v15H3zM3 8l11 8 11-8M3 22l8-8m6 0 8 8M7 4h14" />
    <path d="M1 25h26" strokeDasharray="2 3" opacity=".6" />
  </>,
}

const pixels = {
  waiting: 'M1 2H19V15H10V16H9V17H7V18H4V15H1ZM3 4V13H6V16H7V15H8V14H9V13H17V4ZM9 5H11V9H9ZM9 10H11V12H9Z',
  online: 'M8 0H12V1H13V4H15V5H16V7H15V16H16V17H17V19H3V17H4V16H5V7H4V5H5V4H7V1H8ZM9 2V4H11V2ZM7 7V15H13V7ZM8 11H9V10H10V8H11V10H12V13H11V14H9V13H8ZM0 10H3V12H0ZM17 10H20V12H17ZM1 5H3V7H1ZM17 5H19V7H17Z',
  offline: 'M4 2H16V3H4ZM0 5H20V17H0ZM2 7V8H4V9H6V10H8V11H12V10H14V9H16V8H18V7ZM2 10V15H18V10H16V11H14V12H12V13H8V12H6V11H4V10Z',
}

export function SessionCrest({ group, mobile }: { group: SessionGroup; mobile: boolean }) {
  return mobile
    ? <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" shapeRendering="crispEdges">
        <path d={pixels[group]} fill="currentColor" fillRule="evenodd" />
      </svg>
    : <svg aria-hidden="true" width="26" height="26" viewBox="0 0 28 28" fill="none"
        stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
        {engravings[group]}
      </svg>
}
