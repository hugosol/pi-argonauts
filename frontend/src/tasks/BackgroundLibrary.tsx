import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { apiFetch } from '../security/client'
import { backgroundCss } from './backgroundCss'

type Background = { id: string; name: string; foreground: 'light' | 'dark'; css: string }
type Catalog = { backgrounds: Map<string, Background>; issues: string[] }
const empty: Catalog = { backgrounds: new Map(), issues: [] }
const Library = createContext<Catalog & { refresh: () => void; loading: boolean } | null>(null)

export function useBackgrounds() {
  return useContext(Library)!
}

async function readCatalog(signal: AbortSignal): Promise<Catalog> {
  const response = await apiFetch('/api/task-backgrounds', { signal })
  if (!response.ok) throw new Error('无法读取背景库。')
  const { backgrounds: entries, issues }: { backgrounds: Background[]; issues: string[] } = await response.json()
  const backgrounds = new Map<string, Background>()
  for (const entry of entries) {
    try {
      backgrounds.set(entry.id, { ...entry, css: backgroundCss(entry.css) })
    } catch {
      issues.push(`${entry.id}：style.css 格式错误或包含不支持的绘制规则。`)
    }
  }
  return { backgrounds, issues }
}

export function BackgroundLibrary({ active, children }: { active: boolean; children: ReactNode }) {
  const [catalog, setCatalog] = useState(empty)
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    setLoading(true)
    void readCatalog(request.signal).then(result => {
      if (!request.signal.aborted) setCatalog(result)
    }, () => {
      if (!request.signal.aborted) setCatalog({ ...empty, issues: ['背景库读取失败，请刷新重试。'] })
    }).finally(() => { if (!request.signal.aborted) setLoading(false) })
  }, [])
  useEffect(() => {
    if (active) refresh()
    return () => pending.current?.abort()
  }, [active, refresh])
  return <Library.Provider value={{ ...catalog, refresh, loading }}>{children}</Library.Provider>
}

// Keep author selectors and keyframe names local to one face. Only the product
// controls whether animation runs; the host also clips and ignores pointer input.
const base = `
  * { box-sizing: border-box; }
  .background, .layer { position: absolute; inset: 0; }
  *, *::before, *::after { animation-play-state: var(--task-card-motion, paused) !important; }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; } }
`

export function BackgroundArt({ css }: { css: string }) {
  const attach = useCallback((host: HTMLDivElement | null) => {
    if (!host) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = base + css
    const canvas = document.createElement('div')
    canvas.className = 'background'
    for (let i = 0; i < 3; i++) canvas.appendChild(document.createElement('span')).className = 'layer'
    root.replaceChildren(style, canvas)
  }, [css])
  return <div ref={attach} className="task-card__art" aria-hidden="true" inert />
}
