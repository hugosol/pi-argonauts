import type { Task } from '../controllers/taskController'
import { useIsMobile } from '../app/viewport'

// Keep this order stable: automatic artwork belongs to the Task, not its position.
export const landscapes = [
  ['fortress', '要塞'], ['forest', '森林'], ['harbor', '港湾'], ['valley', '山谷'],
  ['plains', '平原'], ['city', '都城'], ['snow', '雪境'], ['desert', '荒漠'],
] as const
type Scene = typeof landscapes[number][0]
type Subject = Pick<Task, 'id' | 'cardStyle'>

export function isLandscape(id: string): id is Scene {
  return landscapes.some(([key]) => key === id)
}

export function terrain(task?: Subject | null): Scene | undefined {
  if (!task) return
  const chosen = task.cardStyle?.front
  if (chosen && chosen !== 'default') return isLandscape(chosen) ? chosen : undefined
  if (!task.id) return
  let hash = 0
  for (let i = 0; i < task.id.length; i++) hash = Math.imul(31, hash) + task.id.charCodeAt(i) | 0
  return landscapes[(hash >>> 0) % landscapes.length][0]
}

function Pine({ x, y, size }: { x: number; y: number; size: number }) {
  return <path transform={`translate(${x} ${y}) scale(${size / 30})`}
    d="M-1 0v-4l-8 1 6-9-4 1 5-8-3 1 5-12 5 12-3-1 5 8-4-1 6 9-8-1v4Z" />
}

const flag = <path d="M0 0v-18h1v1c-9-4-10 4-20 0 7 9 13 0 19 5V0Z" />
const castle = <g fillRule="evenodd">
  <path d="M135 70V46h4v3h3v-3h4v3h3v-3h4v10h6V37l-2-2h4v-5h4v4h4v-4h4v4h4v-4h4v7h-2v10h9V34l-2-3 9-16 9 16-2 3v17h7V39h4v4h3v-4h4v22Z M166 46h2v-6h-2Z M173 46h2v-6h-2Z M193 38h3v-6h-3Z M141 57h2v-4h-2Z M181 68V56q4-8 8 0v12Z" />
  <g transform="translate(171 31)">{flag}</g>
  <path opacity=".5" d="M123 63V50l5-6 5 6v11zm60-18V24h1v21zm23 7V27h1v25zM128 84l18-24 17-3 10-7 26 4 29-1 12 8v31H130Z" />
</g>
const trees = <g><Pine x={111} y={83} size={24}/><Pine x={127} y={79} size={40}/><Pine x={139} y={75} size={28}/><Pine x={154} y={72} size={58}/><Pine x={222} y={68} size={52}/><Pine x={235} y={71} size={39}/></g>
const landmarks = {
  fortress: castle,
  forest: <>{trees}<path fillRule="evenodd" d="M165 79V39l3-4 2-11 2 12 8-4 9-11 10 10 6 4 2-11 3 11v43h-10V56q0-12-12-18-12 7-12 18v23ZM186 30a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z"/><Pine x={90} y={89} size={34}/></>,
  harbor: <><path fillRule="evenodd" d="M171 66l4-32-3-3v-3h3V17h-2l8-8 8 8h-2v11h3v3l-3 3 5 32ZM177 27h8v-9h-8Zm3 14h2v-5h-2Zm0 14h2v-5h-2Z M197 65V51h-3l12-9 13 9h-3v14Z"/>
    <path d="M86 77h29l-6 4H92Zm13-21v19H87Zm2 4 10 14h-10Z M20 86h91v1H20Zm51-3h43v1H71Zm48-3h42v1h-42Z"/>
    <path opacity=".4" d="M178 23 66 39l111-19Z"/></>,
  valley: <><path fillRule="evenodd" d="M44 64q99-15 190-20v31h-7q-1-24-13-23-12 1-12 34h-7q0-32-13-31-12 1-12 37h-8q0-33-12-32-11 1-11 32h-8q0-29-10-28-11 2-11 24h-6q0-22-10-21-8 1-8 19h-6q0-17-9-16-8 1-8 14H44Z"/>
    <path fill="none" stroke="currentColor" strokeWidth="1.8" d="M42 61q95-15 191-20"/><Pine x={224} y={55} size={39}/><Pine x={235} y={55} size={50}/></>,
  plains: <><path fillRule="evenodd" d="M141 72l5-33-5-5h20l-4 5 5 33h-6l-2-14h-6l-2 14ZM148 48l4-6 3 6-3 5ZM140 32l11-10 12 10ZM194 66l3-22-3-3h16l-3 3 4 22Z"/><g transform="translate(151 23)">{flag}</g>
    <path d="M54 70q65-18 97 1L120 77zm112-4 9-12 14 10ZM94 60q-3-6-9-4 7-1 9 2 5-5 11-4-7-2-11 6Z"/></>,
  city: <path fillRule="evenodd" d="M104 81V65l6-6 7 5V50l6-12 5 12v9l7-8 7 5V39l4-7 3-16 3 16 5 7v9l6-11 5 6v-9l5-6 5-23 5 23 6 6v14l6-6 2-12 5 10v12l7-4 2-19 4 17 6 5v11l6-7 13 10v25ZM174 45h3v-9h-3Zm7 0h3v-9h-3Zm-34 6h3v-9h-3Zm15 13h4v-9h-4Zm35-9h2v-5h-2ZM117 76V69h4v7Zm68 0V62q5-10 10 0v14Z"/>,
  snow: <><path fillRule="evenodd" d="M51 91l59-41 14 5 39-46 27 32 10-6 40 41v16ZM121 65l18-17 7 2 14-29-5 23 9-6 12 9-12-26 25 31 12-10 18 24-19-15-9 10-15-7-9 6-11-10-11 12-7-6Z"/><Pine x={185} y={83} size={32}/><Pine x={214} y={73} size={45}/><Pine x={229} y={70} size={30}/></>,
  desert: <><circle cx="136" cy="41" r="19" opacity=".45"/><path fillRule="evenodd" d="M149 68v-6h5V36h-5v-4l35-17 36 17v4h-6v28h5v4ZM160 36v26h7V36Zm14 0v26h7V36Zm14 0v26h7V36Zm14 0v26h7V36Zm-38-6h40l-20-10Z M97 76l11-33 13 33Z"/></>,
}

// One three-unit cell per pixel, with a distinct skyline even on the narrow cards.
const pixels: Record<Scene, string> = {
  fortress: 'M41 26V16h2v2h2v-2h2v4h3V11h2v2h2v-2h2v6h3V9h-1V7h2V4h2v3h2v2h-1v10h3v-5h2v2h2v-2h2v11ZM53 12V5h-6V3h7v9Z',
  forest: 'M48 27V15h2v-3h3V9h3V6h4v3h3v3h3v3h2v12h-5V16h-3v-3h-4v3h-3v11Z',
  harbor: 'M56 23V14h1V9h-2V7h2V4h1V2h3v2h2v3h2v2h-2v5h1v9Zm11 0v-6h-2v-2h3v-2h4v2h3v2h-1v6ZM30 25h9v2h-9Zm2-2v-3h2v-3h2v6Z',
  valley: 'M12 21h16v-2h17v-2h14v-2h18v11h-5v-7h-7v2h-2v10h-3V21h-2v-1h-6v2h-2v9h-3v-8h-2v-2h-6v2h-2v8h-3v-7h-2v-1h-6v2h-2v4H12Z',
  plains: 'M48 27V14h-2v-2h3v-2h2V3h-6V1h7v9h3v2h2v2h-2v13h-2V16h-3v11Zm15-3v-9h-2v-2h3v-2h4v2h2v2h-2v9Z',
  city: 'M34 27V19h4v-3h2v3h3v-7h2V9h2V6h1v3h2v3h2v4h3V9h2V6h1V2h2v4h1v3h2v8h3v-5h2V9h2v3h2v5h3v2h4v7Z',
  snow: 'M19 30v-4h6v-4h7v-4h5v-3h4v-4h3V8h4V5h3V2h4v4h4v4h3v3h4v-2h4v3h3v3h4v5h3v9ZM45 17v-4h4V9h3V6h2v5h3v4h3v3h-5v-3h-3v-2h-3v4Z',
  desert: 'M49 24v-3h2V12h-2V9h5V7h4V5h6v2h4v2h5v3h-2v9h2v3Zm5-12v9h3v-9Zm6 0v9h3v-9Zm6 0v9h2v-9Z',
}

export function TaskLandscape({ task, className, scene = terrain(task) }: {
  task?: Subject | null; className?: string; scene?: Scene
}) {
  const mobile = useIsMobile()
  return <svg className={className} aria-hidden="true" data-landscape={scene ?? 'ridge'}
    viewBox="0 0 240 92" preserveAspectRatio="xMaxYMax meet" fill="currentColor" focusable="false">
    {mobile ? <g transform="scale(3)" shapeRendering="crispEdges">
      <path opacity=".13" d="M0 24h9v-2h5v-2h6v-2h5v-2h4v-3h4v3h6v3h7v-2h6v-3h9v4h9v2h10v11H0Z"/>
      {scene && <path d={pixels[scene]} fillRule="evenodd" opacity=".46"/>}
      {scene === 'forest' && <path opacity=".44" d="M31 29v-7h2v-5h2v-5h2v5h2v5h2v-6h2V9h2v7h2v7h2v6Zm35-4v-7h2v-5h2V7h2v6h2v5h2v-3h2v4h2v6Z"/>}
      <path fill="var(--nier-positive)" opacity=".3" d="M0 28h17v-2h11v2h12v-2h5v-2h8v-2h11v-2h11v-2h5v13H0Z"/>
    </g> : <>
      <path opacity=".1" d="M0 78 26 65 40 67 68 49 76 53 83 48 100 57 124 40 129 43 146 32 166 41 173 39 194 45 221 33 240 44V92H0Z"/>
      <path opacity=".12" d="M0 83 22 74 41 77 72 61 79 63 98 54 120 69 148 53 164 54 200 39 222 50 240 41V92H0Z"/>
      <g opacity=".38">{scene && landmarks[scene]}</g>
      <path opacity=".22" d="M0 86Q34 75 63 82L98 86 126 80 139 73 160 70 169 63 191 61 206 55 240 62V92H0Z"/>
      <path opacity=".26" d="M74 92 131 84 142 80 161 79 174 72 208 67 227 58 240 57V92Z"/>
      <path fill="none" stroke="currentColor" opacity=".28" d="M6 83q22-6 42-4m-25 9 42-2m105-12 21-4m-40 13 14-2m31-9 24-5m-13 6 9-2m7-7 13-4"/>
    </>}
  </svg>
}
