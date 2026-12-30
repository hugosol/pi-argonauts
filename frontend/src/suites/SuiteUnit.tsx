import type { Suite, SuiteType } from '../controllers/suiteController'
import './suiteUnit.css'

// Both atlases share this row order. The last two rows belong to fixed Suites.
export const professions = [
  ['knight', '骑士'], ['heavy-knight', '重甲骑士'], ['pegasus-knight', '天马骑士'], ['wyvern-rider', '龙骑士'],
  ['samurai', '武士'], ['ninja', '忍者'], ['shrine-maiden', '巫女'], ['onmyoji', '阴阳师'],
  ['mage', '法师'], ['dark-mage', '暗法师'], ['cleric', '神官'], ['summoner', '召唤师'],
  ['archer', '弓箭手'], ['pirate', '海盗'], ['berserker', '狂战士'], ['thief', '盗贼'],
] as const

type Host = Suite['harness']

export function professionIndex(icon?: string) {
  return icon ? Math.max(0, professions.findIndex(([id]) => id === icon)) : 0
}

export function SuiteUnit({ host, type, icon, large }: { host: Host; type?: SuiteType; icon?: string; large?: boolean }) {
  const row = type === 'system' ? professions.length : type === 'common' ? professions.length + 1 : professionIndex(icon)
  return <span className="suite-unit" aria-hidden="true" data-host={host} data-large={large}>
    <svg viewBox="0 0 54 48" fill="none" stroke="currentColor">
      <path d="M5 34 27 26 49 34 27 42Z" fill="currentColor" fillOpacity=".2" strokeOpacity=".52" />
      <path d="M16 30 38 38M16 38 38 30" opacity=".4" />
      <path d="M5 34 27 42 49 34" strokeWidth="1.5" />
      <path className="unit-brackets" d="M8 30 1 34 8 38M46 30 53 34 46 38M21 43 27 46 33 43" />
    </svg>
    <span className="unit-sprite" style={{ backgroundPositionY: `${-row * 32}px` }} />
  </span>
}

export function HostFlag({ host }: { host: Host }) {
  const heavy = host === 'omp'
  return <svg className="suite-flag" data-host={host} aria-hidden="true" viewBox="0 0 22 26" width="22" height="26">
    <path fill="currentColor" d={heavy ? 'M1 1H21V18L11 25 1 18Z' : 'M1 1H21V25L11 19 1 25Z'} />
    <path stroke="var(--nier-raised)" strokeWidth="1.2" strokeLinejoin="round" fill="none"
      d={heavy ? 'M11 5 14 8V14L11 19 8 14V8ZM3 6 6 8V11L4 10ZM19 6 16 8V11L18 10ZM9 10H13M11 10V14' : 'M11 17C10 12 4 14 3 6Q8 8 11 13 14 8 19 6C18 14 12 12 11 17ZM8 5H14M10 5 9 9M12 5 13 9'} />
  </svg>
}
