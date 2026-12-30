const icons = {
  task: {
    outline: 'M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5',
    accent: 'M9 7l8 5-8 5Z',
  },
  dock: {
    outline: 'M2 4h8l3 3h9v13H2ZM2 10h20',
    accent: 'M6 13.5h12v3H6Z',
  },
  agent: {
    outline: 'M12 5V2M9 2h6M9 12v1M15 12v1',
    accent: 'M5 5h14l3 3v10l-3 3H5l-3-3V8ZM6 9h12v7H6Z',
  },
  viewer: {
    outline: 'M2 12l6-6h8l6 6-6 6H8Z',
    accent: 'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  },
  suite: {
    outline: 'M2 12l10 5 10-5M2 17l10 5 10-5',
    accent: 'M12 2l10 5-10 5L2 7Z',
  },
  brick: {
    outline: 'M2 8v10l8 4 12-6V6M10 12v10',
    accent: 'M2 8l12-6 8 4-12 6Z',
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

export type AppIconName = keyof typeof icons

export function AppIcon({ name, selected, className }: { name: AppIconName; selected?: boolean; className?: string }) {
  const { outline, accent } = icons[name]
  return <svg className={className} aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter">
    <path d={outline} />
    <path d={accent} fillRule="evenodd" fill={selected ? 'currentColor' : 'none'} />
  </svg>
}
