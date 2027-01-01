/// <reference lib="es2024.promise" />
import { apiFetch } from './client'

export function objectUrl(blob: Blob, signal: AbortSignal): string {
  signal.throwIfAborted()
  const url = URL.createObjectURL(blob)
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
  return url
}

export async function mediaUrl(input: string, signal: AbortSignal): Promise<string> {
  const response = await apiFetch(input, { signal })
  if (!response.ok) throw new Error('资源读取失败。')
  const blob = await response.blob()
  signal.throwIfAborted()
  // A blob: navigation inherits the creator's origin but not the response's sandbox.
  // Keep SVG and untyped resources opaque, even when opened outside an <img>.
  if (/^(?:image\/(?:png|apng|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|font\/(?:woff2?|ttf|otf))$/i.test(blob.type)) {
    return objectUrl(blob, signal)
  }
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const reader = new FileReader()
  const abort = () => reader.abort()
  signal.addEventListener('abort', abort, { once: true })
  reader.onloadend = () => {
    signal.removeEventListener('abort', abort)
    if (typeof reader.result === 'string') resolve(reader.result)
    else reject(reader.error ?? signal.reason)
  }
  reader.readAsDataURL(blob)
  return promise
}
