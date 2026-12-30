import type { Suite, SuiteType } from '../controllers/suiteController'
import type { Capability } from './SuiteCapabilities'
import { SuiteUnit } from './SuiteUnit'

// Matching path commands let the browser interpolate each feather, keeping the roots anchored.
function PiWings({ folded }: { folded: boolean }) {
  const wing = <g strokeLinecap={folded ? 'butt' : 'round'} strokeLinejoin={folded ? 'miter' : 'round'}>
    <path strokeWidth="3.5" fill="var(--nier-positive)" fillOpacity={folded ? .13 : 0} d={folded
      ? 'M0 73Q10 35 36 8Q65-24 39-84Q38-34 18-5L0 20'
      : 'M0 73Q13 33 43 12Q81-8 96-68Q45-50 22-14L0 20'} />
    <path strokeWidth="2.6" d={folded
      ? 'M43-57Q48-24 16 13M43-24Q36-4 9 31M32 4Q18 16 8 44M22 44 6 80'
      : 'M85-55Q62-18 17 17M70-19Q38-4 10 34M47 8Q27 18 9 46M21 44 8 76'} />
    <path strokeWidth={folded ? 3.5 : 2} stroke={folded ? 'var(--nier-positive)' : 'currentColor'} d={folded
      ? 'M49-53 55-61 58-65M57-31 72-10 51 12M42 23 35 41 17 60'
      : 'M61-43 71-60 81-76M67 13 79 4 91-5M37 39 47 33 57 26'} />
    <g strokeWidth="2" fill={folded ? 'var(--nier-positive)' : 'var(--nier-ground)'}>
      <circle cx={folded ? 60 : 82} cy={folded ? -68 : -79} r="3" />
      <circle cx={folded ? 72 : 94} cy={folded ? -10 : -7} r="3" />
      <circle cx={folded ? 35 : 60} cy={folded ? 41 : 24} r="3" />
    </g>
  </g>
  return <g className="suite-wings">{wing}<g transform="scale(-1 1)">{wing}</g></g>
}

type Props = { host: Suite['harness']; type?: SuiteType; icon?: string; codemodeOnly: boolean }

export function SuiteOrbit({ host, type, icon, codemodeOnly }: Props) {
  return <div className="suite-diagram" aria-hidden="true">
    <svg className="suite-orbit" viewBox="-200 -246 400 492" preserveAspectRatio="none" fill="none" stroke="currentColor">
      <ellipse rx="174" ry="219" vectorEffect="non-scaling-stroke" />
      <ellipse rx="166" ry="209" strokeDasharray="1 7" strokeWidth="1.6" />
      <path d="M0-223v8M0 215v8M-178 0h8m340 0h8" />
      <g fill="var(--nier-ink)" stroke="var(--nier-raised)" strokeWidth="1.5">
        <circle className="suite-tracer" r="4.5" />
        <circle className="suite-tracer" r="3.5" />
      </g>
    </svg>
    <svg className="suite-halo" viewBox="-106 -106 212 212" fill="none" stroke="currentColor">
      <circle r="100" strokeDasharray="2 6" />
      {host === 'pi' ? <PiWings folded={codemodeOnly} /> : <>
        <path d="M0-76 45-58 87-8 0 55-87-8-45-58ZM-73 11 0 65 73 11M-65 27 0 76 65 27" />
        <path d="M0-81 5-76 0-71-5-76Z" fill="var(--nier-negative)" stroke="none" />
      </>}
    </svg>
    <SuiteUnit host={host} type={type} icon={icon} large />
  </div>
}

const signals = {
  skills: <path d="M51-50 55-35 68-30 55-26 51-10 47-26 34-30 47-35ZM66-12 68-6 74-4 68-2 66 4 64-2 58-4 64-6ZM33-55l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" />,
  extensions: <g fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M0-66 59-44V-4Q59 38 0 67Q-59 38-59-4V-44Z" />
    <path d="M-52-22V-39L-22-50M52-22V-39L22-50M-25 44 0 59 25 44" />
  </g>,
  mcp: <path d="M-66 51Q4 7 66-65Q19 9-66 51Z" />,
  prompts: <g fill="var(--nier-raised)" stroke="currentColor" strokeWidth="2">
    <path d="M39-40H64Q72-40 72-31H64V-5Q64 2 57 2H33Q26 2 26-7H33V-34Q33-40 39-40Z" />
    <path d="M33-7H51Q51 2 57 2M64-31V-34Q64-40 68-39M40-29H58M40-22H55M40-15H49" />
  </g>,
  lsp: <ellipse cy="31" rx="78" ry="29" fill="none" stroke="currentColor" strokeWidth="2" />,
  dap: <path d="M0-60l5 8-5 8-5-8ZM-56-22l4 7-4 7-4-7ZM56-22l4 7-4 7-4-7ZM-42 27l3 6-3 6-3-6ZM42 27l3 6-3 6-3-6Z" />,
}

// Each button owns its signal, so feedback also works without a Brick association.
export function SuiteSignal({ kind }: { kind: Capability }) {
  return <svg className="suite-signal" viewBox="-90 -90 180 180" aria-hidden="true" fill="currentColor" stroke="var(--nier-raised)">
    {signals[kind]}
  </svg>
}
