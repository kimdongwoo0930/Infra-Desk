import { lazy, Suspense, useEffect, useState } from 'react'
import type { ThemeName } from '../../shared/bridge'
import { api } from './api'
import { AppShell } from './layout/AppShell'
import { startData, useData } from './stores/data'

// 빌드한 앱에서는 이 가져오기가 통째로 빠진다
const Gallery = import.meta.env.DEV ? lazy(() => import('./gallery/Gallery')) : null

export function App() {
  const theme = useData((s) => s.settings?.general.theme)
  const ready = useData((s) => s.settings !== null)
  const [gallery, setGallery] = useState(false)

  useEffect(() => startData(), [])
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined
    const stops = [
      window.dev?.onGallery(() => setGallery(true)),
      window.dev?.onTheme((next) => void api.settings.update({ general: { theme: next } }))
    ]
    return () => stops.forEach((stop) => stop?.())
  }, [])

  useEffect(() => {
    if (!ready) return // 설정을 읽기 전에는 처음 상태(다크)를 그대로 둔다
    const next: ThemeName = theme ?? 'dark'
    document.documentElement.dataset.theme = next
    window.api.setNativeTheme(next)
  }, [ready, theme])

  if (Gallery && gallery) {
    return (
      <div className="flex h-screen flex-col">
        {/* 맥 창 버튼 자리 */}
        <div className="h-header-height flex-none border-b border-line bg-surface [-webkit-app-region:drag]" />
        <main className="relative flex-1 overflow-auto p-6">
          <Suspense>
            <Gallery onClose={() => setGallery(false)} />
          </Suspense>
        </main>
      </div>
    )
  }
  return <AppShell />
}
