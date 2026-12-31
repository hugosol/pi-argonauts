// 纹章用奇偶填充镂空，悬停和反白时透出按钮的实际底色。
function crest(shape: string, hollow: string, solid = '', detail = '') {
  return { normal: shape + hollow, selected: shape + solid, detail }
}

const icons = {
  crossedSwords: crest(
    'M12.5 7.4 9.6 4.1 1.2 1.2 4.1 9.6 7.4 12.5 30.3 33.6 26.7 37.4 28 40.9 33.9 35.7 41 43 40.4 45.2 44.8 47 47 44.8 45.2 40.4 43 41 35.7 33.9 40.9 28 37.4 26.7 33.6 30.3Z'
    + 'M25.46 20.46 37.5 7.4 40.4 4.1 48.8 1.2 45.9 9.6 42.6 12.5 29.54 24.54Z'
    + 'M20.67 25.67 16.4 30.3 12.6 26.7 9.1 28 14.3 33.9 7 41 4.8 40.4 3 44.8 5.2 47 9.6 45.2 9 43 16.1 35.7 22 40.9 23.3 37.4 19.7 33.6 24.33 29.33Z',
    'M5.3 5.3 10.5 8.6 32.2 31.5 31.5 32.2 8.6 10.5ZM44.7 5.3 39.5 8.6 26.9 21.9 28.1 23.1 41.4 10.5ZM22.03 27.03 17.8 31.5 18.5 32.2 22.97 27.97Z',
  ),
  dock: crest(
    'M18 2 21.5 6 19.5 9V34L18 36 16.5 34V9L14.5 6ZM22 7Q28 3 35 6T48 6L42 13 48 21Q41 24 34 21T22 22Z'
    + 'M2 34 14 27.5V31L8.5 34 25 42 41.5 34 25 26 22 27.5V24L25 22.5 48 34V37.5L25 49 2 37.5Z',
    'M25 9Q29 6.8 35 9T42 10L38 13 42 19Q38 19.5 34 18T25 17ZM29 32 33 34 29 36 25 34Z',
    'M30 9 33 13 30 17 27 13ZM12.5 34 14 33V35L18 39 22 35V30L25 28 37.5 34 25 40Z',
  ),
  agent: crest(
    'M13 3H40C45 3 48 6 48 12V16H40V36C40 43 37 47 31 47H10C5 47 2 44 2 39V34H8V10C8 6 10 4 13 3ZM40 7V13H45Q45 7 40 7ZM5.5 37V39Q5.5 44 11 44H25Q22 41 22 37Z'
    + 'M15 14H33V17H15ZM15 21H27V24H15ZM15 28H23V31H15ZM31 24 35 29 31 34 27 29Z',
    'M11.5 34H25.5V38C25.5 46 36.5 46 36.5 37V11L37.5 6.5H15Q11.5 6.5 11.5 11Z',
  ),
  viewer: crest(
    'M25 14A10.5 10.5 0 1 1 24.99 14Z',
    'M25 17A7.5 7.5 0 1 1 24.99 17ZM25 19 28.5 24.5 25 30 21.5 24.5Z',
    'M25 17 29 24 25 32 21 24Z',
    'M1 24Q25 -1 49 24Q25 52 1 24ZM7 24Q25 6 43 24Q25 44 7 24ZM25 1 29 9 25 8 21 9ZM8 6 16 10 12 12ZM42 6 34 10 38 12ZM25 48 20 40 25 41 30 40ZM6 39 11 36 14 38ZM44 39 39 36 36 38Z',
  ),
  suite: crest(
    'M10 33 13 29C9 15 23 7 34 12L38 10 37 14 44 21 32 24 45 24 41 38 31 42 23 35 22 38 34 45 28 48 8 40 13 35Z',
    'M16 29 18 27 16 21Q20 11 32 15L38 20 26 22 20 19 25 30 30 38 21 30 17 34 14 33ZM30 27 34 38 38 36 41 27ZM16 37 26 43 15 39ZM33 27H35.1L36 33.3 34.5 34.5Z',
    'M16 31 19 27 16 20 26 25 32 41 22 30ZM33 29 36 28 36 34 34 35ZM38 28 41 27 40 33 38 34Z',
    'M24 10C17 0 9 9 8 17L4 25 4 16 1 20C2 7 10 -1 19 2Q25 3 29 9ZM22 11C13 14 11 5 8 24L5 29Q15 26 16 18Z',
  ),
  brick: crest(
    'M48 1 45 13 41 16.35V16L28.83 11.7 36 4ZM1 28 5 29 9 33Q11 40 16.4 44.3L16 46 4 33Z'
    + 'M10 17 24 12 38 17V26Q38 39 24 46Q10 39 10 26Z',
    'M43.7 5.4 37.6 7.3 32.39 12.96 33.97 13.52ZM13.5 19.5 24 15.7 34.5 19.5V26Q34.5 36 24 42Q13.5 36 13.5 26ZM22.5 20H25.5V25.5H32V28.5H25.5V37L24 38.5 22.5 37V28.5H16V25.5H22.5Z',
    'M22 18H26V25H33V29H26V39L24 41 22 39V29H15V25H22Z',
    'M9 35 14 40 12 41 7 45 7 47 3 49 0 46 2 42 4 42Z',
  ),
  task: {
    outline: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5',
    accent: 'M9 7l8 5-8 5Z',
  },
  map: {
    outline: 'M2 16h6v6H2ZM16 16h6v6h-6ZM12 8v4M5 16v-4h14v4',
    accent: 'M9 2h6v6H9Z',
  },
  console: {
    outline: 'M2 3h20v15H10l-5 4v-4H2ZM14 14h4',
    accent: 'M7 7l4 3.5L7 14',
  },
  behavior: {
    outline: 'M12 2l9 5v10l-9 5-9-5V7ZM12 2v5M12 17v5',
    accent: 'M12 7l5 5-5 5-5-5Z',
  },
  trigger: {
    outline: 'M3 7V3h4M17 21h4v-4',
    accent: 'M14 2 4 14h7l-1 8 10-12h-7Z',
  },
  service: {
    outline: 'M2 3h20v7H2ZM2 14h20v7H2ZM14 6.5h4M14 17.5h4',
    accent: 'M5.5 5h4v3h-4ZM5.5 16h4v3h-4Z',
  },
  security: {
    outline: 'M12 2 3 5v6c0 5 5 9 9 11 4-2 9-6 9-11V5Z',
    accent: 'M8 10h8v6H8ZM10 10V8a2 2 0 0 1 4 0v2',
  },
  login: {
    outline: 'M10 12 2 20v2h5v-3h3v-3h2l2-2M10 12a6.5 6.5 0 1 1 4 2',
    accent: 'M15 6h3v3h-3Z',
  },
  config: {
    outline: 'M2 5h4m5 0h11M2 12h12m5 0h3M2 19h6m5 0h9',
    accent: 'M6 2.5h5v5H6ZM14 9.5h5v5h-5ZM8 16.5h5v5H8Z',
  },
}

export type AppIconName = keyof typeof icons | 'brickCard'

export function AppIcon({ name, selected, className }: { name: AppIconName; selected?: boolean; className?: string }) {
  const icon = icons[name === 'brickCard' ? 'brick' : name]
  if ('normal' in icon) {
    const emblem = <>
      <path d={selected ? icon.selected : icon.normal} />
      {icon.detail && <path d={icon.detail} />}
    </>
    return <svg className={className} aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 50 50"
      fill="currentColor" fillRule="evenodd">
      {name === 'brickCard' ? <g transform="rotate(10 25 25)">
        <rect x="9" y="4" width="32" height="42" rx="3" stroke="currentColor" strokeWidth="3" fill="none" />
        <path d="M15 9H35V11H15ZM15 39H35V41H15Z" />
        <g transform="translate(12 12) scale(.52)">{emblem}</g>
      </g> : emblem}
    </svg>
  }
  const { outline, accent } = icon
  return <svg className={className} aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter">
    <path d={outline} />
    <path d={accent} fillRule="evenodd" fill={selected ? 'currentColor' : 'none'} />
  </svg>
}
