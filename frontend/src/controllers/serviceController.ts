import { apiFetch } from '../security/client'
import { openEventStream } from '../security/eventStream'

export type ServiceConfig = {
  name: string
  description: string
  workingDirectory: string
  useProxy: boolean
  startCommand: string
  stopCommand: string
  urlMode: 'none' | 'fixed' | 'output' | 'command'
  urls: string[]
  urlCommand: string
  urlPattern: string
}

export type Service = ServiceConfig & {
  id: string
  managed: boolean
  busy: boolean
  canOpen: boolean
}

export function isUrlMode(value: unknown): value is ServiceConfig['urlMode'] {
  return value === 'none' || value === 'fixed' || value === 'output' || value === 'command'
}

function isService(value: unknown): value is Service {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.id === 'string' && row.id.length > 0 && typeof row.name === 'string' &&
    typeof row.description === 'string' && typeof row.workingDirectory === 'string' &&
    typeof row.useProxy === 'boolean' && typeof row.startCommand === 'string' && typeof row.stopCommand === 'string' &&
    isUrlMode(row.urlMode) && Array.isArray(row.urls) && row.urls.every(url => typeof url === 'string') &&
    typeof row.urlCommand === 'string' && typeof row.urlPattern === 'string' &&
    typeof row.managed === 'boolean' && typeof row.busy === 'boolean' && typeof row.canOpen === 'boolean'
}

const base = '/api/services'
const path = (id: string) => `${base}/${encodeURIComponent(id)}`

export async function fetchServices(signal: AbortSignal): Promise<Service[]> {
  const response = await apiFetch(base, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('服务列表读取失败')
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !('services' in body) ||
    !Array.isArray(body.services) || !body.services.every(isService)) throw new Error('服务列表格式错误')
  return body.services
}

export function watchServices(onChange: () => void, onError: () => void) {
  const source = openEventStream(`${base}/events`)
  source.addEventListener('message', onChange)
  source.addEventListener('error', onError)
  return () => source.close()
}

export class ServiceError extends Error {}

async function send(url: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: object) {
  const response = await apiFetch(url, {
    method, cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    if (response.status === 400 || response.status === 502) {
      const error: unknown = await response.json().catch(() => null)
      if (error && typeof error === 'object' && 'code' in error && 'message' in error && typeof error.message === 'string') {
        const safe = response.status === 400
          ? error.code === 'service-proxy' || (error.code === 'invalid-service' && (method === 'PUT' || url === base))
          : error.code === 'command-exit' || error.code === 'command-failed'
        if (safe) throw new ServiceError(error.message)
      }
    }
    if (response.status === 409) throw new ServiceError('服务正在处理其他操作或托管状态已变化，请核对后再操作。')
    if (response.status === 404) throw new ServiceError('服务不存在，请刷新列表。')
    throw new ServiceError(`请求失败（HTTP ${response.status}）。`)
  }
  return response
}

export function saveService(id: string | undefined, config: ServiceConfig) {
  return id ? send(path(id), 'PUT', config) : send(base, 'POST', config)
}

export function setServiceProxy(id: string, useProxy: boolean) {
  return send(path(id), 'PATCH', { useProxy })
}

export function startService(id: string) {
  return send(`${path(id)}/start`, 'POST', {})
}

export function stopService(id: string, confirmUnmanaged: boolean) {
  return send(`${path(id)}/stop`, 'POST', { confirmUnmanaged })
}

export function deleteService(id: string) {
  return send(path(id), 'DELETE')
}

export async function serviceLinks(id: string): Promise<URL[]> {
  const response = await send(`${path(id)}/links`, 'POST', {})
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !('urls' in body) || !Array.isArray(body.urls) || !body.urls.length) {
    throw new ServiceError('未获取到网页地址。')
  }
  if (!('localBrowser' in body) || typeof body.localBrowser !== 'boolean' ||
    !('localIps' in body) || !Array.isArray(body.localIps) || !body.localIps.every(ip => typeof ip === 'string')) {
    throw new ServiceError('网页地址来源无效。')
  }
  const target = body.localBrowser ? '127.0.0.1' : window.location.hostname
  const urls = new Map<string, URL>()
  for (const value of body.urls) {
    const url = typeof value === 'string' ? URL.parse(value) : null
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      throw new ServiceError('网页地址无效，仅支持 HTTP 和 HTTPS。')
    }
    const host = url.hostname.replace(/\.$/, '')
    if (host === 'localhost' || host.endsWith('.local') || host === '0.0.0.0' || /^127(?:\.\d+){3}$/.test(host) ||
      host === '[::]' || host === '[::1]' || body.localIps.includes(host.startsWith('[') ? host.slice(1, -1) : host)) {
      url.hostname = target
    }
    urls.set(url.href, url)
  }
  return [...urls.values()]
}
