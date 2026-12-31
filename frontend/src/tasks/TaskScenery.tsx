import type { landscapes } from './TaskLandscape'

// Two screen pixels per cell. Keep the lower-right 16 × 13 cells clear of landmarks.
const clouds = <path fill="#fff9df" d="M0 7h4V5h3V4h5v2h3v1h4v1H0ZM34 5h4V4h3V2h5v1h3v2h7v1H34ZM24 9h6v1h-6Z"/>
const gulls = <path fill="#485572" d="M0 0h2v1h2V0h2v1H5v1H1V1H0ZM8 3h2v1h1V3h2v1h-1v1H9V4H8Z"/>
const fir = <path d="M0 0h1v3h1v2h1v2H2v1h1v2h1v2H2v1h2v2h1v2H1v2H0v-2h-4v-2h1v-2h2v-1h-2v-2h1V8h1V7h-1V5h1V3h1Z"/>

const scenery = {
  fortress: <>
    <path fill="#a6d9e7" d="M0 0h56v26H0Z"/>
    <path fill="#eae8c3" d="M0 10h56v16H0Z"/>
    {clouds}
    <path fill="#86b1ae" d="M0 12h3v-2h4V9h3v2h3v2h4v2h15v-2h5v-2h4V9h4V8h4v2h3v2h4v14H0Z"/>
    <path fill="#548b77" d="M0 14h6v2h5v2h23v-2h6v-2h4v1h4v-2h5v-1h3v14H0Z"/>
    <path fill="#3d455d" d="M8 20v-9h3v2h2v-2h3V7h3v2h2V1h1v6h2v2h2V7h3v6h2v-3h3v2h2v-2h3v5h-1v6H8Z"/>
    <path fill="#b63439" d="M22 2h4v1h6v1h-2v1h1v1h-6V5h-3Z"/>
    <path fill="#ff7350" d="M22 2h4v1h4v1h-5V3h-3Z"/>
    <path fill="#8a93a0" d="M17 8h1v2h4V8h1v2h4V8h1v8h3v-3h7v7H9v-6h8Z"/>
    <path fill="#dfdcc5" d="M17 10h7v1h-7ZM18 12h6v4h-6ZM9 14h5v5H9ZM32 13h4v1h-4ZM32 15h3v5h-3ZM15 17h15v4H15Z"/>
    <path fill="#414761" d="M19 12h1v2h-1ZM22 12h1v2h-1ZM11 15h1v2h-1ZM33 16h1v2h-1ZM20 21v-3h1v-1h3v1h1v3Z"/>
    <path fill="#355d55" d="M0 18h4v1h4v-1h3v1h4v1h14v-1h5v1h6v-2h6v-1h10v9H0Z"/>
    <path fill="#87ad54" d="M0 20h6v1h9v-1h13v1h8v1h9v-2h11v6H0Z"/>
    <path fill="#efd482" d="M21 20h3v1h4v2h-5v1h-4v2h-9v-1h5v-2h6v-1h4v-1h-4Z"/>
    <path fill="#c9d96e" d="M2 21h4v1H2ZM8 22h6v1H8ZM28 23h7v1h-7ZM32 21h4v1h-4Z"/>
    <path fill="#31594c" d="M0 22h2v2h3v-1h2v2h3v1H0ZM26 26v-1h5v-1h4v-1h5v-1h8v4Z"/>
  </>,
  forest: <>
    <path fill="#c4e5be" d="M0 0h56v26H0Z"/>
    <path fill="#fff1ac" d="M12 6h27v14H12Z"/>
    <path fill="#83b58a" d="M0 4h9v3h3V5h1V3h1v2h1v3h2v2h2V8h1V6h1v2h1v3h8v-1h2V8h1V5h1v3h1v1h2V6h2V4h1v2h2v2h4V4h10v22H0Z"/>
    <g fill="#458774">
      <g transform="translate(10 2)">{fir}</g><g transform="translate(15 7)">{fir}</g>
      <g transform="translate(37 5)">{fir}</g><g transform="translate(44 1)">{fir}</g>
    </g>
    <path fill="#275e54" d="M0 12h9v2h4v2h5v2h12v-3h7v-1h8v-3h11v15H0Z"/>
    <path fill="#404f4a" d="M17 20V9h1V6h1v3h2V8h2V6h2V4h2v2h2v2h2v1h2V6h1v3h1v11Z"/>
    <path fill="#b2b482" d="M18 19v-9h4V9h2V7h1V6h2v2h2v1h1v1h4v9Z"/>
    <path fill="#fff0ad" d="M18 10h4V9h2V7h1V6h2v1h-1v1h-1v2h-2v1h-5ZM18 13h2v5h-2ZM30 10h3v1h-3ZM31 13h1v5h-1Z"/>
    <path fill="#32645b" d="M21 19v-6h2v-2h2v-1h2v1h2v2h1v6ZM25 8h2v2h-2Z"/>
    <path fill="#7ee7b0" d="M23 19v-5h1v-1h1v-1h2v1h1v1h1v5Z"/>
    <path fill="#fff8ba" d="M25 19v-4h1v-2h1v3h1v3Z"/>
    <path fill="#6caa5c" d="M0 18h12v1h6v-1h4v1h9v-1h6v1h9v-2h10v9H0Z"/>
    <path fill="#d7d680" d="M22 19h8v1h-4v1h-5v1h7v1h5v3H21v-1h4v-1h-5v-1h-3v-2h5Z"/>
    <g fill="#214b46">
      <g transform="translate(4 0) scale(1.4)">{fir}</g><g transform="translate(10 9)">{fir}</g>
      <g transform="translate(40 8)">{fir}</g><g transform="translate(50 -2) scale(1.5)">{fir}</g>
    </g>
    <path fill="#3d8260" d="M2 7h2V4h1v4H2ZM0 13h2v-2h2v2H3v1H0ZM8 16h2v-2h1v3H8ZM38 14h2v-2h1v3h-3ZM46 10h2V8h2v2h-1v1h-3Z"/>
    <path fill="#173e3d" d="M0 20h6v2h4v1h4v1h4v1h3v1H0ZM30 26v-2h4v-2h4v-1h6v-1h12v6Z"/>
    <path fill="#ffdc65" d="M13 19h1v1h-1ZM6 22h2v1H6ZM15 23h1v1h-1ZM32 20h2v1h-2ZM36 16h1v1h-1ZM10 10h1v1h-1Z"/>
  </>,
  harbor: <>
    <path fill="#80cce7" d="M0 0h56v26H0Z"/>
    <path fill="#c1e9e8" d="M0 8h56v8H0Z"/>
    {clouds}
    <g transform="translate(24 3)">{gulls}</g>
    <path fill="#6297ad" d="M0 11h5v2h6v1h10v-1h3v1h16v-2h4v-2h4V9h4v2h4v6H0Z"/>
    <path fill="#348bb0" d="M0 15h56v11H0Z"/>
    <path fill="#59c4ce" d="M0 15h56v2H40v1h-9v-1H0ZM0 19h25v1h-8v1H0ZM18 22h14v1h8v1H23v-1h-5ZM5 24h8v1H5Z"/>
    <path fill="#354760" d="M8 17v-5h1V8H8V6h1V4h1V3h2V1h1v2h2v1h1v2h1v2h-1v4h1v5Z"/>
    <path fill="#fff4cd" d="M10 8h5v4h1v4H9v-4h1Z"/>
    <path fill="#b6bac0" d="M13 8h2v4h1v4h-3Z"/>
    <path fill="#d84c42" d="M9 4h2V3h3v1h2v1H9ZM10 10h5v2h-5ZM9 14h7v2H9Z"/>
    <path fill="#ffe36b" d="M10 5h2v2h-2ZM13 5h2v2h-2Z"/>
    <path fill="#414d60" d="M0 12h4v2h3v1h11v1h3v2h3v1H0Z"/>
    <path fill="#88ae58" d="M0 11h3v2h4v1h3v1h8v1H5v-1H0Z"/>
    <path fill="#30445e" d="M32 8h1v11h6v1h-2v1h-9v-1h-2v-1h6Z"/>
    <path fill="#fffbe0" d="M31 10h1v8h-7v-1h1v-2h2v-2h2v-2h1ZM34 12h1v2h1v1h1v2h1v1h-4Z"/>
    <path fill="#e95942" d="M33 8h4v1h-2v1h-2ZM28 19h7v1h-7Z"/>
    <path fill="#ffeec2" d="M18 15h7v1h-7ZM0 19h12v1H0ZM15 20h5v1h-5ZM26 21h12v1H26ZM7 23h9v1H7ZM21 24h4v1h-4ZM35 23h2v1h-2Z"/>
    <path fill="#226287" d="M0 21h9v1H0ZM16 22h4v1h-4ZM28 22h6v1h-6ZM0 25h19v1H0ZM31 25h17v1H31Z"/>
  </>,
  valley: <>
    <path fill="#f9d7a1" d="M0 0h56v26H0Z"/>
    {clouds}
    <path fill="#c5a5a5" d="M0 3h6v2h4v2h3v2h5V8h3V6h3V4h3v2h2v2h3v1h6V7h4V5h3V3h4V2h7v24H0Z"/>
    <path fill="#798c94" d="M0 6h9v2h4v2h4v2h4v2h4v-1h4v-2h4V9h4V7h4V6h3v2h12v18H0Z"/>
    <path fill="#427574" d="M0 9h8v2h5v3h4v2h4v2h6v-1h4v-2h4v-3h5V9h4V7h6V5h6v21H0Z"/>
    <path fill="#99ccba" d="M22 17h5v1h-2v2h5v2h-3v2h-5v2H10v-1h7v-2h6v-1h4v-1h-5Z"/>
    <path fill="#544651" d="M4 10h46v11h-3v-6h-1v-1h-2v-1h-3v1h-2v1h-1v7h-4v-7h-1v-1h-2v-1h-3v1h-2v1h-1v8h-4v-8h-1v-1h-2v-1h-3v1h-2v1h-1v7H4Z"/>
    <path fill="#bc8060" d="M5 11h44v1H5ZM7 12h8v1h-2v1h-2v7H7ZM18 12h10v1h-2v1h-2v8h-3v-8h-1v-1h-2ZM31 12h10v1h-2v1h-2v7h-3v-7h-1v-1h-2Z"/>
    <path fill="#ffdc94" d="M5 10h43v1H5ZM10 13h2v1h-2ZM21 13h2v2h-2ZM21 17h1v3h-1ZM34 13h2v2h-2ZM34 16h1v2h-1ZM20 22h4v1h-4Z"/>
    <path fill="#294e50" d="M0 9h6v3h3v4h3v3h4v2h4v2h-4v2h-5v1H0ZM24 26v-2h5v-2h3v-3h5v-3h3v-3h3v-3h6V7h7v19Z"/>
    <path fill="#789644" d="M0 9h6v2H3v2H0ZM7 16h5v3h4v1h-6v-2H7ZM13 21h6v1h-6ZM33 19h6v2h-6ZM38 16h5v1h-5ZM43 10h7v2h-7Z"/>
    <g fill="#213e43"><g transform="translate(3 0)">{fir}</g><g transform="translate(51 -2)">{fir}</g></g>
  </>,
  plains: <>
    <path fill="#98d7df" d="M0 0h56v26H0Z"/>
    <path fill="#fff1b4" d="M0 11h56v15H0Z"/>
    {clouds}
    <g transform="translate(22 5)">{gulls}</g>
    <path fill="#85ac80" d="M0 12h5v1h7v1h7v-1h5v-1h4v1h5v1h6v-2h5v-2h5v1h4v1h3v14H0Z"/>
    <path fill="#698d41" d="M0 15h12v1h16v-1h8v-1h11v1h9v11H0Z"/>
    <path fill="#d8c150" d="M0 16h8v1h16v1h9v2H0ZM27 16h15v-1h14v4H38v-1H27Z"/>
    <path fill="#fff092" d="M0 16h7v1H0ZM3 18h14v1H3ZM22 18h8v1h-8ZM31 16h12v1H31Z"/>
    <path fill="#553d36" d="M9 19v-4h1v-3H9v-2H8V9h2V8h2V7h2V1h1v6h2v1h2v1h2v1h-1v2h-1v3h1v4h-3v-3h-1v-1h-3v1h-1v3ZM13 12v1h3v-1Z" fillRule="evenodd"/>
    <path fill="#d54730" d="M15 2h5v1h4v1h-2v1h-5V4h-2ZM10 9h2V8h5v1h2v1h-9Z"/>
    <path fill="#e7a14c" d="M10 11h8v1h-8ZM11 12h1v4h-1ZM10 16h1v3h-1ZM17 13h1v3h-1ZM13 14h3v1h-3Z"/>
    <path fill="#694539" d="M30 17v-3h1v-2h-2v-1h2v-1h2V8h1v2h2v1h2v1h-2v2h1v3h-2v-2h-3v2Z"/>
    <path fill="#e2843f" d="M31 11h5v1h-5ZM32 13h3v1h-3Z"/>
    <path fill="#b1bc42" d="M0 19h12v1h11v1h8v1h9v4H0Z"/>
    <path fill="#e99f37" d="M0 21h8v1h7v1h7v1h7v2H0ZM32 20h8v-1h16v7H44v-2h-6v-2h-6Z"/>
    <path fill="#ffda63" d="M0 21h7v1H0ZM9 22h6v1H9ZM16 23h6v1h-6ZM0 23h6v1H0ZM7 24h8v1H7ZM33 20h6v1h-6Z"/>
    <path fill="#f9e69e" d="M26 16h2v1h-3v1h-3v1h7v1h5v2h-4v1h-4v1h-3v2h-9v-1h4v-2h5v-1h5v-1h2v-1h-8v-1h-3v-1h3v-1h4Z"/>
    <path fill="#3f663b" d="M0 23h2v1h2v1h5v1H0ZM27 26v-1h4v-2h2v1h2v-2h3v1h6v3Z"/>
  </>,
  city: <>
    <path fill="#c4b5df" d="M0 0h56v26H0Z"/>
    <path fill="#ffceb0" d="M0 7h56v19H0Z"/>
    {clouds}
    <path fill="#a688a5" d="M0 12h4v-2h3v2h2V9h1V7h1v2h1v4h6V8h2V6h1v2h1v4h6V9h1V7h1v2h2v4h6v-3h2V8h1v2h2v3h4v-2h3v-1h3v3h3v13H0Z"/>
    <path fill="#4a4568" d="M5 20v-6h2v-2h1V9h1v3h1v2h3v-4h1V8h1V5h1v3h1v2h1v4h2v-2h1V9h-1V8h2V6h1V3h1V1h1v2h1v3h1v2h2v1h-1v5h2v-2h1v-2h1V7h1v3h1v2h1v3h3v-2h1v-2h1v2h1v2h2v6H5Z"/>
    <path fill="#e6ad86" d="M6 15h5v5H6ZM14 11h3v7h-3ZM17 15h5v5h-5ZM22 9h5v10h-5ZM27 15h4v6h-4ZM31 13h3v7h-3ZM35 16h6v5h-6Z"/>
    <path fill="#fff0b8" d="M6 15h3v4H6ZM14 11h2v6h-2ZM18 15h3v2h-3ZM22 9h3v8h-3ZM27 15h3v3h-3ZM31 13h2v6h-2ZM35 16h3v4h-3Z"/>
    <path fill="#378498" d="M13 10h2V8h1v2h1v1h-4ZM21 8h2V6h1V4h1v3h1v1h1v1h-6ZM31 12h1v-2h1v2h1v1h-3Z"/>
    <path fill="#67435b" d="M15 12h1v2h-1ZM23 10h1v2h-1ZM25 10h1v2h-1ZM22 13h5v1h-5ZM32 14h1v2h-1ZM7 16h1v2H7Z"/>
    <path fill="#b45950" d="M0 15h2v-1h2v1h2v2h5v-1h2v1h2v2h3v-2h2v-1h2v-1h4v1h2v1h2v2h5v-2h2v1h2v2h5v6H0Z"/>
    <path fill="#f7c17f" d="M1 17h4v3H1ZM9 18h5v4H9ZM19 18h10v4H19ZM35 19h3v3h-3Z"/>
    <path fill="#383952" d="M0 18h4v1h3v2h6v-1h4v1h5v-2h1v-1h2v1h1v2h4v-2h2v1h4v2h6v-3h6v-2h8v9H0Z"/>
    <path fill="#78617c" d="M0 21h5v4H0ZM7 22h5v4H7ZM15 22h5v3h-5ZM27 22h6v4h-6ZM36 23h4v3h-4Z"/>
    <path fill="#ffe28e" d="M2 22h1v2H2ZM8 23h1v1H8ZM10 23h1v1h-1ZM17 23h1v1h-1ZM28 23h1v2h-1ZM31 23h1v2h-1Z"/>
  </>,
  snow: <>
    <path fill="#85bade" d="M0 0h56v26H0Z"/>
    <path fill="#c2e1eb" d="M0 7h56v19H0Z"/>
    {clouds}
    <path fill="#8babc8" d="M0 11h4V9h3V7h3v2h3v2h3v2h14v-2h4V9h4V7h3V5h2v2h2v2h3v2h4v2h4v13H0Z"/>
    <path fill="#496596" d="M0 19h5v-2h3v-2h3v-2h3v-2h2V9h2V7h2V5h2V3h2V1h2v2h2v3h2v2h2v2h2v2h3v-2h3v2h2v2h3v2h3v2h8v8H0Z"/>
    <path fill="#86a8d1" d="M5 19h4v-2h3v-2h3v-2h3v-3h4V8h2V6h2v5h2v2h2v2h2v2h3v2h-5v-2h-3v-2h-3v2h-3v2h-4v2H5ZM35 14h3v-2h2v2h2v2h2v3h-4v-2h-3v-2h-2Z"/>
    <path fill="#fafcf4" d="M9 17h2v-4h3v-2h2V9h2V7h2V5h2V3h2V1h2v2h2v3h2v2h2v2h2v2h-3v-1h-2V9h-2v3h-2v-2h-2v2h-2v2h-2v2h-2v-3h-2v2h-2v2ZM37 10h3v2h2v2h-2v-1h-2v1h-3v-2h2Z"/>
    <path fill="#c0e2ed" d="M25 3h1v2h2v2h1v2h-2V8h-1v2h-2V8h-2v2h-2V8h1V7h2V6h2ZM12 16h3v-1h2v1h-1v2h-4Z"/>
    <path fill="#37617a" d="M0 14h6v2h4v2h4v1h4v1h6v-2h5v1h5v-2h6v-2h5v-1h6v-2h5v14H0Z"/>
    <path fill="#cde5ef" d="M0 17h6v2h5v1h6v1h8v-1h6v-1h6v-1h6v-2h13v10H0Z"/>
    <path fill="#fffdf5" d="M0 18h6v2h5v1h7v1h11v-1h6v-1h6v3h-9v1H20v-1h-8v-1H0ZM13 25h12v1H13Z"/>
    <g fill="#203f5b">
      <g transform="translate(4 7)">{fir}</g><g transform="translate(12 13) scale(.7)">{fir}</g>
      <g transform="translate(36 10) scale(.9)">{fir}</g><g transform="translate(48 5) scale(1.2)">{fir}</g>
    </g>
    <path fill="#97c7dd" d="M2 12h2v-2h1v3H2ZM1 17h2v-2h1v2H3v1H1ZM10 20h2v-1h1v2h-3ZM34 15h2v-2h1v3h-3ZM33 19h2v-1h1v2h-3Z"/>
    <path fill="#345377" d="M0 22h5v1h5v1h4v1h4v1H0ZM27 26v-1h4v-1h5v-1h5v3Z"/>
  </>,
  desert: <>
    <path fill="#f59a62" d="M0 0h56v26H0Z"/>
    <path fill="#ffbd6a" d="M0 6h56v20H0Z"/>
    <path fill="#ffdf8e" d="M0 9h56v17H0ZM27 4h10v1H27ZM41 3h9v1h-9ZM0 5h6v1H0Z"/>
    <path fill="#fff6bf" d="M9 2h5v1h2v2h1v5h-1v2h-2v1H9v-1H7v-2H6V5h1V3h2Z"/>
    <path fill="#dc8053" d="M0 14h5v-2h4v-2h2V8h2v2h2v2h2v2h18v-2h5V9h2V7h6v3h2v2h4v1h2v13H0Z"/>
    <path fill="#a95140" d="M0 15h11v-2h1V8h1v2h2v2h2v2h3v3h16v-2h6v-2h6v-3h2v2h4v1h2v13H0Z"/>
    <path fill="#713e3a" d="M15 19v-2h2v-1h1v-6h-2V8h3V7h3V6h3V5h4v1h3v1h3v1h3v2h-2v6h1v1h2v2Z"/>
    <path fill="#e0924f" d="M17 9h20v1H17ZM18 8h3V7h3V6h6v1h3v1h3v1H18ZM18 11h3v5h-3ZM23 11h3v5h-3ZM28 11h3v5h-3ZM33 11h2v5h-2ZM17 16h19v1H17ZM16 18h22v1H16Z"/>
    <path fill="#ffe593" d="M16 8h3V7h3V6h3V5h4v1h-4v1h-3v1h-3v1h-3ZM19 9h16v1H19ZM18 11h1v5h-1ZM23 11h1v5h-1ZM28 11h1v5h-1ZM33 11h1v5h-1ZM17 16h14v1H17Z"/>
    <path fill="#f8b751" d="M0 14h5v1h5v1h3v2h4v1h10v1h6v-1h5v-2h5v-1h6v-1h7v11H0Z"/>
    <path fill="#ffdf82" d="M0 14h5v1h5v1h3v1H8v-1H4v-1H0ZM2 19h8v1H2ZM15 20h10v1H15ZM30 20h4v-1h4v-1h5v1h-4v1h-4v1h-5Z"/>
    <path fill="#db7136" d="M0 19h4v1h5v1h6v1h6v1h7v-1h6v-1h5v-1h6v-2h11v8H0Z"/>
    <path fill="#9e4732" d="M0 21h4v1h4v1h5v1h7v1h10v1H0ZM31 26v-2h5v-1h3v-2h5v5Z"/>
    <path fill="#ffb357" d="M5 21h3v1H5ZM14 23h5v1h-5ZM25 24h5v1h-5ZM34 22h4v1h-4Z"/>
  </>,
}

export function TaskScenery({ scene }: { scene: typeof landscapes[number][0] }) {
  return <svg className="task-card__scenery" aria-hidden="true" focusable="false" data-landscape={scene}
    viewBox="0 0 56 26" preserveAspectRatio="none" shapeRendering="crispEdges">
    {scenery[scene]}
  </svg>
}
