import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from './check-test-network-policy.mjs'

test('new tests cannot bind sockets directly or hide them in an exempt directory', () => {
  for (const file of ['backend/tests/new_case.rs', 'backend/tests/common/other.rs']) {
    assert.match(inspect(file, 'async fn case() { tokio::net::TcpListener::bind(address).await; }').join('\n'), /Direct network listener/)
  }
  assert.match(inspect('frontend/browser-tests/new.spec.ts', 'test("case", () => { net.createServer().listen(port, host) })').join('\n'), /Direct network listener/)
})

test('renamed imports cannot bypass listener checks', () => {
  assert.match(inspect('backend/tests/new_case.rs', 'use tokio::net::TcpListener as Listener; async fn case() { Listener::bind(address); }').join('\n'), /Listener imports/)
  assert.match(inspect('frontend/tests/new.test.ts', 'import { Server as Hidden } from "node:net"; new Hidden()').join('\n'), /Network modules/)
})

test('registered infrastructure exception does not cover another function', () => {
  for (const name of ['bind_app_on', 'reserve_high_loopback']) {
    assert.deepEqual(inspect('backend/tests/common/mod.rs', `async fn ${name}() { TcpListener::bind(address); }`), [])
  }
  assert.match(inspect('backend/tests/common/mod.rs', 'async fn accidental() { TcpListener::bind(address); }').join('\n'), /Direct network listener/)
})

test('ignored tests cannot open listeners and comments do not count as listeners', () => {
  const file = 'backend/tests/server/ignored.rs'
  assert.match(inspect(file, '#[test]\n#[ignore]\nfn case() { TcpListener::bind(address); }').join('\n'), /Direct network listener/)
  assert.deepEqual(inspect(file, '#[test]\nfn case() { /* TcpListener::bind(address) */ }'), [])
})
