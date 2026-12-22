// 데이터 확인용 임시 화면과 (개발 때만) 부품 모아 보기. 4단계에서 3단 레이아웃으로 바꾼다
import { lazy, Suspense, useEffect, useState } from 'react'
import type { ThemeName } from '../../shared/bridge'
import type { Settings } from '../../shared/models'
import { api } from './api'
import { DataPreview } from './DataPreview'

// 빌드한 앱에서는 이 가져오기가 통째로 빠진다
const Gallery = import.meta.env.DEV ? lazy(() => import('./gallery/Gallery')) : null

const themes: { id: ThemeName; name: string }[] = [
  { id: 'dark', name: '다크' },
  { id: 'light', name: '라이트' }
]

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [gallery, setGallery] = useState(false)
  const theme: ThemeName = settings?.general.theme ?? 'dark'

  useEffect(() => api.settings.changed(setSettings), [])
  useEffect(() => {
    if (import.meta.env.DEV) return window.dev?.onGallery(() => setGallery(true))
    return undefined
  }, [])

  useEffect(() => {
    if (!settings) return // 설정을 읽기 전에는 처음 상태(다크)를 그대로 둔다
    document.documentElement.dataset.theme = theme
    window.api.setNativeTheme(theme)
  }, [settings, theme])

  return (
    <div className="flex h-screen flex-col">
      {/* 왼쪽 여백은 맥 창 버튼 자리 */}
      <header className="flex h-header-height flex-none items-center gap-2 border-b border-line bg-surface pr-4 pl-24 [-webkit-app-region:drag]">
        <Logo />
        <span className="text-heading">InfraDesk</span>
        <div className="ml-auto flex gap-1 [-webkit-app-region:no-drag]">
          {themes.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              aria-pressed={theme === id}
              onClick={() => void api.settings.update({ general: { theme: id } })}
              className="h-control-sm rounded-sm border border-line-control px-3 text-body-strong aria-pressed:bg-surface-selected"
            >
              {name}
            </button>
          ))}
        </div>
      </header>

      <main className="relative flex-1 overflow-auto p-6">
        {Gallery && gallery ? (
          <Suspense>
            <Gallery onClose={() => setGallery(false)} />
          </Suspense>
        ) : (
          <DataPreview settings={settings} />
        )}
      </main>
    </div>
  )
}

function Logo() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="stroke-accent"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="7" rx="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01" />
    </svg>
  )
}
