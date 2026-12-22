// 토큰 확인용 임시 화면. 4단계(3단 레이아웃)에서 지운다
import { useEffect, useState } from 'react'
import type { ThemeName } from '../../shared/bridge'
import type { Settings } from '../../shared/models'
import { api } from './api'
import { DataPreview } from './DataPreview'

const themes: { id: ThemeName; name: string }[] = [
  { id: 'dark', name: '다크' },
  { id: 'light', name: '라이트' }
]

// Tailwind가 찾을 수 있게 클래스 이름을 그대로 적는다
const colors = [
  'bg-bg',
  'bg-surface',
  'bg-surface-input',
  'bg-surface-sunken',
  'bg-surface-hover',
  'bg-surface-selected',
  'bg-line',
  'bg-line-control',
  'bg-line-pop',
  'bg-ink',
  'bg-ink-secondary',
  'bg-ink-muted',
  'bg-accent',
  'bg-accent-ink',
  'bg-accent-soft',
  'bg-on-accent',
  'bg-primary',
  'bg-on-primary',
  'bg-success',
  'bg-success-soft',
  'bg-warning',
  'bg-warning-soft',
  'bg-danger',
  'bg-danger-soft',
  'bg-on-danger',
  'bg-overlay',
  'bg-chart-1',
  'bg-chart-2',
  'bg-control-off'
]

const textStyles = [
  { className: 'text-title', sample: 'discord-bot' },
  { className: 'text-heading', sample: '컨테이너' },
  { className: 'text-body', sample: '서버를 한 화면에서 관리해요' },
  { className: 'text-body-strong', sample: 'SSH 연결' },
  { className: 'text-small', sample: '14일째 실행' },
  { className: 'text-label', sample: '이름 · 이미지 · 상태' },
  { className: 'text-caption', sample: 'OCI · 3' },
  { className: 'text-code', sample: '/home/ubuntu/app 0O1lI' },
  { className: 'text-terminal', sample: 'ubuntu@discord-bot:~$ docker ps' }
]

const shapes = [
  'rounded-sm',
  'rounded-md',
  'rounded-lg',
  'rounded-full',
  'rounded-lg shadow-pop',
  'rounded-lg shadow-dialog'
]

export function TokenPreview() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const theme: ThemeName = settings?.general.theme ?? 'dark'

  useEffect(() => api.settings.changed(setSettings), [])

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

      <main className="flex-1 space-y-8 overflow-auto p-6">
        <DataPreview settings={settings} />

        <section className="space-y-3">
          <h2 className="text-heading">색</h2>
          <ul className="grid grid-cols-6 gap-3">
            {colors.map((color) => (
              <li key={color} className="space-y-1">
                <div className={`h-10 rounded-md border border-line-control ${color}`} />
                <div className="text-code text-ink-muted">{color.slice(3)}</div>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-heading">글자</h2>
          <ul className="space-y-2 rounded-lg border border-line bg-surface p-4">
            {textStyles.map(({ className, sample }) => (
              <li key={className} className="flex items-baseline gap-4">
                <span className="w-32 flex-none text-code text-ink-muted">{className.slice(5)}</span>
                <span className={className}>{sample}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-heading">모서리와 그림자</h2>
          <ul className="flex flex-wrap gap-6">
            {shapes.map((shape) => (
              <li
                key={shape}
                className={`flex h-16 w-40 items-center justify-center border border-line bg-surface text-code text-ink-secondary ${shape}`}
              >
                {shape.split(' ').at(-1)}
              </li>
            ))}
          </ul>
        </section>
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
