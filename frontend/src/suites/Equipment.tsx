import { AppIcon } from '../app/AppIcon'
import { nativeResources, type Brick } from '../controllers/suiteController'
import type { Capability } from './SuiteCapabilities'
import staff from './equipment/staff.png'
import grimoire from './equipment/grimoire.png'
import wingedBoots from './equipment/winged-boots.png'
import orb from './equipment/orb.png'
import shield from './equipment/shield.png'
import sword from './equipment/sword.png'
import armor from './equipment/armor.png'
import scroll from './equipment/scroll.png'
import eye from './equipment/eye.png'
import swordShield from './equipment/sword-shield.png'

const items = {
  'staff': { sprite: staff, path: 'M26 3 34 12 26 21 18 12Z M26 7 23 12 26 17 29 12Z M10 6Q10 24 22 25L24 28 24 43 26 49 28 43 28 28 30 25Q42 24 42 6L37 10Q37 19 26 23 15 19 15 10Z M16 26 22 28 22 31 11 34Z M30 28 36 26 41 34 30 31Z' },
  'grimoire': { sprite: grimoire, path: 'M3 12Q14 9 25 16Q36 9 47 12V41Q36 38 25 46Q14 38 3 41Z M7 15V36Q15 35 23 41V19Q14 13 7 15ZM43 15Q36 13 27 19V41Q35 35 43 36Z M10 20Q15 19 20 22V25Q15 22 10 23ZM10 27Q15 26 20 29V32Q15 29 10 30Z M30 22Q35 19 40 20V23Q35 22 30 25ZM30 29Q35 26 40 27V30Q35 29 30 32Z M25 0 27 5 33 7 27 9 25 14 23 9 17 7 23 5Z' },
  'winged-boots': { sprite: wingedBoots, path: 'M11 9H32L29 17 22 23 26 31 37 34Q46 34 48 45H24L13 41V45H3V35L14 28Z M15 13 18 30 8 37 13 37 26 41H42L24 35 18 22 26 15 27 13Z M25 25 32 14 49 3 44 14 35 17 42 17 38 22 31 23 36 25 28 29Z' },
  'orb': { sprite: orb, path: 'M25 2A18 18 0 1 0 25.01 2Z M25 6A14 14 0 1 0 25.01 6Z M25 8 28 17 37 20 28 23 25 32 22 23 13 20 22 17Z M5 28Q7 36 19 40L10 44 8 48H42L40 44 31 40Q43 36 45 28Q43 42 25 43Q7 42 5 28Z' },
  'shield': { sprite: shield, path: 'M25 2 45 10V22Q45 39 25 49Q5 39 5 22V10Z M25 7 9 13V22Q9 36 25 44Q41 36 41 22V13Z M25 11 37 16V22Q37 33 25 40Z M12 20 22 17V22L13 25Z M14 28 22 25V30L17 32Z' },
  'sword': { sprite: sword, path: 'M48 2 44 15 21 35 15 29 35 6Z M42 8 36 11 19 29 21 31 40 13Z M6 21 14 25 25 36 29 44 21 40 10 29Z M12 33 17 38 9 45 9 48 4 49 1 46 2 41 5 41Z' },
  'armor': { sprite: armor, path: 'M4 13 15 4Q25 15 35 4L46 13 49 22 39 24 37 33 42 42 25 48 8 42 13 33 11 24 1 22Z M16 10 10 15 17 32 25 35 33 32 40 15 34 10Q25 20 16 10Z M16 36 14 40 25 44 36 40 34 36 25 39Z M25 16 29 24 25 32 21 24Z' },
  'scroll': { sprite: scroll, path: 'M13 3H39Q48 3 48 16H39V38Q39 47 30 47H11Q2 47 2 34H9V10Q9 6 13 3Z M14 7 13 10V34H25Q25 43 30 43Q35 43 35 38V11L36 7Z M7 38Q8 43 12 43H23L21 38Z M17 14H31V17H17ZM17 21H27V24H17Z M25 25 29 29 25 33 21 29Z' },
  eye: { sprite: eye, symbol: 'viewer' },
  'sword-shield': { sprite: swordShield, symbol: 'brick' },
} as const

type Item = keyof typeof items
const defaults = {
  skills: 'grimoire', extensions: 'armor', prompts: 'scroll', mcp: 'sword', lsp: 'eye', dap: 'orb',
} as const satisfies Record<Capability, Item>
const resources = Object.keys(defaults) as Capability[]

export function brickKinds(brick: Brick) {
  return resources.filter(kind => {
    if (kind === 'mcp' || kind === 'lsp' || kind === 'dap') return Object.keys(brick[nativeResources[kind]]).length > 0
    return brick[kind].length > 0
  })
}

// A newer preset is still a valid Brick. Never turn its ID into a URL or a file path.
export function equipmentId(brick: Brick, kinds = brickKinds(brick)): Item {
  if (brick.icon !== undefined) return Object.hasOwn(items, brick.icon) ? brick.icon as Item : 'sword-shield'
  return kinds.length === 1 ? defaults[kinds[0]] : 'sword-shield'
}

export function Equipment({ brick, mobile, kinds }: { brick: Brick; mobile: boolean; kinds?: Capability[] }) {
  const id = equipmentId(brick, kinds)
  const item = items[id]
  if (mobile) return <img src={item.sprite} alt="" data-equipment={id} width="48" height="48" draggable={false} />
  if ('symbol' in item) return <AppIcon name={item.symbol} />
  return <svg viewBox="0 0 50 50" aria-hidden="true" fill="currentColor" data-equipment={id}>
    <path fillRule="evenodd" d={item.path} />
  </svg>
}
