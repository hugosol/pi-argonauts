export function ChronicleMark() {
  return <svg className="chronicle-mark" aria-hidden="true" viewBox="0 0 56 48" width="52" height="46"
    stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <g className="chronicle-paper">
      <path d="M11 12H7C1 12 1 3 7 3H47C51 3 53 6 52 10L45 39C44 43 42 45 38 45H7C1 45 1 36 7 36H9L15 9" />
      <path d="M7 12C10 12 10 7 7 7H46C42 10 44 14 49 13M7 36H40C36 39 38 44 41 44M7 41H37M12 36L17 13" />
      <path d="M39 7L37 16L34 13L30 16L32 7Z" fill="currentColor" />
    </g>
    <g className="chronicle-ink">
      <path d="M21 17H27M20 21H39M19 25H36M18 29H30" />
      <path d="M37 27L40 30L37 33L34 30Z" fill="currentColor" stroke="none" />
    </g>
  </svg>
}

export function TitleFlourish({ chapter = false }: { chapter?: boolean }) {
  return <svg className="title-flourish" aria-hidden="true" width="20" height="18" viewBox="0 0 20 18"
    fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
    <path d={chapter
      ? 'M1 9H5.5A3.5 3.5 0 0 1 10 5.7C12 0 19 2 19 6.5C19 10.5 13.5 10 13.5 7.5Q13.5 6 15.3 6.5'
      : 'M1 9H10C15 9 13.5 2.5 9.5 5.5'} />
    <path d="M5 12H16C20 12 19 17.5 15.5 15.5" />
  </svg>
}

const strokes = {
  view: <><path d="M1 12H4Q12 4 20 12H23M4 12Q12 20 20 12M6 7Q12 3 18 7M6 17Q12 21 18 17" /><path className="view-pupil" d="M12 9L15 12L12 15L9 12Z" /></>,
  resume: <path d="M4 4V20M9 4L21 12L9 20Z" />,
  rerun: <><path d="M3 5V11H9M3 11A9 9 0 1 1 5 18" /><path d="M11 9L16 12L11 15Z" fill="currentColor" stroke="none" /></>,
  retro: <><path d="M9 21H3V2H14L18 6V9M13 2V7H18M7 9H11M7 13H8M19 19L22 22" /><circle cx="15" cy="15" r="5" /></>,
}

const pixels = {
  view: <><path fillRule="evenodd" d="M0 10H4V8H8V6H16V8H20V10H24V14H20V16H16V18H8V16H4V14H0ZM4 10V14H8V16H16V14H20V10H16V8H8V10Z" /><path className="view-pupil" fillRule="evenodd" d="M9 9H15V15H9ZM11 11V13H13V11Z" /></>,
  resume: <path fillRule="evenodd" d="M4 4H6V20H4ZM10 4H12V6H15V8H18V10H21V14H18V16H15V18H12V20H10ZM12 8V16H15V14H18V10H15V8Z" />,
  rerun: <path d="M2 4H4V8H6V6H8V4H18V6H20V8H22V18H20V20H18V22H8V20H6V18H4V16H6V18H9V20H17V18H19V16H20V9H18V7H16V6H9V8H7V10H10V12H2ZM11 10H13V12H16V14H13V16H11Z" />,
  retro: <path fillRule="evenodd" d="M2 2H14V4H16V6H18V8H14V4H4V20H9V22H2ZM6 8H12V10H6ZM12 10H18V12H20V18H22V20H24V22H20V20H18V18H16V20H12V18H10V12H12ZM12 12V17H18V12Z" />,
}

export function CommandIcon({ action }: { action: keyof typeof strokes }) {
  return <svg className="agent-command-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24">
    <g className="command-ink" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{strokes[action]}</g>
    <g className="command-pixels" fill="currentColor" shapeRendering="crispEdges">{pixels[action]}</g>
  </svg>
}
