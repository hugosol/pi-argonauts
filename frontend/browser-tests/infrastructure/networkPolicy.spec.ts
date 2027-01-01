import { expect, test } from '@playwright/test'
import { startLoopbackHttpServer } from '../support/support'

test('browser dependencies accept connections only on IPv4 loopback', async () => {
  const server = await startLoopbackHttpServer((request, response) => {
    response.end(request.socket.localAddress)
  })
  try {
    const url = new URL(server.baseURL)
    expect(url.hostname).toBe('127.0.0.1')
    expect(Number(url.port)).toBeGreaterThanOrEqual(49152)
    expect(await (await fetch(url)).text()).toBe('127.0.0.1')
  } finally {
    await server.close()
  }
})
