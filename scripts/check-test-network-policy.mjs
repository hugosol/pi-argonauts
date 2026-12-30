import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Exact infrastructure functions, not directory-wide exemptions. Runtime helpers
// enforce addresses; this check catches accidental new listener implementations.
const infrastructure = new Map([
  ['backend/tests/common/mod.rs', new Set(['bind_app_on', 'reserve_high_loopback'])],
  ['frontend/browser-tests/support/support.ts', new Set(['browserListenPort', 'startLoopbackHttpServer'])],
])

function files(directory) {
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name)
    return entry.isDirectory() ? files(target) : /\.(rs|tsx?|mjs|cjs|js)$/.test(entry.name) ? [target] : []
  })
}

// Keep offsets/newlines so diagnostics point at the original file. Mask comments
// and literals before looking for executable APIs (including Rust raw strings).
function codeOnly(source) {
  return source.replace(/r(#+)?"[\s\S]*?"\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g,
    text => text.replace(/[^\n]/g, ' '))
}

export function inspect(relative, source) {
  const code = codeOnly(source)
  const errors = []
  const functions = [...code.matchAll(/\b(?:fn|function)\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g)]
  const enclosing = offset => functions.findLast(item => item.index < offset)
  const report = (offset, message) => errors.push(`${relative}:${source.slice(0, offset).split('\n').length}: ${message}`)
  const allowed = offset => infrastructure.get(relative)?.has(enclosing(offset)?.[1])
  if (relative !== 'frontend/browser-tests/support/support.ts') {
    for (const match of source.matchAll(/(?:from\s*|require\s*\(|import\s*\()\s*['"](?:node:)?(?:net|dgram|http|https|http2|tls)['"]/g)) {
      report(match.index, 'Network modules must stay in the controlled server infrastructure (aliases are not an escape).')
    }
  }
  if (!infrastructure.has(relative)) {
    for (const match of code.matchAll(/\buse\s+[^;]*(?:TcpListener|UdpSocket|TcpSocket|ServiceDaemon|socket2)[^;]*;/g)) {
      report(match.index, 'Listener imports must stay in the controlled infrastructure (including renamed imports).')
    }
  }
  const primitives = /\b(?:TcpListener|UdpSocket|TcpSocket|ServiceDaemon|Socket)\s*::\s*(?:bind|new|new_v4|new_v6)\s*\(|\b(?:axum|hyper)\s*::\s*serve\s*\(|\b(?:Bun|Deno)\s*\.\s*serve\s*\(|\bnew\s+(?:WebSocketServer|Server)\s*\(|\b(?:createServer|createSocket)\s*\(|\.\s*(?:listen|bind)\s*\(/g
  for (const match of code.matchAll(primitives)) {
    if (!allowed(match.index)) report(match.index, 'Direct network listener outside approved infrastructure; use the loopback test helper.')
  }
  return errors
}

export function checkRepository(base = root) {
  return ['backend/tests', 'frontend/tests', 'frontend/browser-tests'].flatMap(directory =>
    files(path.join(base, directory)).flatMap(file => inspect(path.relative(base, file).replaceAll('\\', '/'), fs.readFileSync(file, 'utf8'))))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkRepository()
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  } else {
    console.log('Test network policy: passed (listeners are restricted to loopback helpers).')
  }
}
