import { vi } from 'vitest'

// jsdom does not provide object URLs. Keep each test's binary resources inspectable until revoked.
export function stubObjectUrls() {
  let serial = 0
  const blobs = new Map<string, Blob>()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(blob: Blob) {
      const url = `blob:${location.origin}/${++serial}`
      blobs.set(url, blob)
      return url
    }
    static revokeObjectURL(url: string) {
      blobs.delete(url)
    }
  })
  return blobs
}

export function pictureResponse() {
  return new Response(Uint8Array.of(137, 80, 78, 71), { headers: { 'Content-Type': 'image/png' } })
}
