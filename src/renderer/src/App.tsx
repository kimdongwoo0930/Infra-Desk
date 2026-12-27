import { lazy, Suspense, useEffect, useState } from 'react'
import { FirstRun } from './features/first-run/FirstRun'
import { AppShell } from './layout/AppShell'
import { TitleBar } from './layout/TitleBar'
import { startData, useData } from './stores/data'
import { restoreScreen, useUi } from './stores/ui'

// 빌드한 앱에서는 이 가져오기가 통째로 빠진다
const Gallery = import.meta.env.DEV ? lazy(() => import('./gallery/Gallery')) : null

export function App() {
  const theme = useData((s) => s.settings?.general.theme)
  const ready = useData((s) => s.settings !== null)
  const restored = useUi((s) => s.restored)
  const [gallery, setGallery] = useState(false)

  useEffect(() => startData(), [])
  useEffect(() => void restoreScreen(), [])
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined
    return window.dev?.onGallery(() => setGallery(true))
  }, [])

  useEffect(() => {
    if (!ready) return // 설정을 읽기 전에는 창을 열 때의 테마를 그대로 둔다
    // 아직 고르지 않았으면 첫 실행 화면이 미리 보기 테마를 입힌다
    if (!theme) return window.api.setTheme('dark', true)
    document.documentElement.dataset.theme = theme
    window.api.setTheme(theme, true)
  }, [ready, theme])

  if (Gallery && gallery) {
    return (
      <div className="flex h-screen flex-col">
        <TitleBar />
        <main className="relative flex-1 overflow-auto p-6">
          <Suspense>
            <Gallery onClose={() => setGallery(false)} />
          </Suspense>
        </main>
      </div>
    )
  }
  // 첫 실행인지 알기 전에는 바탕만 보인다
  if (!ready || !restored) return null
  return theme ? <AppShell /> : <FirstRun />
}
