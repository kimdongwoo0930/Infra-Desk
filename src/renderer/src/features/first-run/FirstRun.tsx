// 테마를 아직 고르지 않았을 때 앱 대신 나오는 화면
import { Check } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import type { ThemeName } from '../../../../shared/bridge/bridge'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { ToastStack } from '../../components/ui/Toast'
import { Logo, LogoTile } from '../../layout/Logo'
import { recoverFocus } from '../../lib/focus'
import { changeSettings, useData } from '../../stores/data'
import { goHome } from '../../stores/ui'
import { ThemePreview } from './ThemePreview'

const THEMES: { value: ThemeName; name: string; hint: string }[] = [
  { value: 'dark', name: '다크', hint: '어두운 바탕 · 밤이나 터미널을 오래 볼 때' },
  { value: 'light', name: '라이트', hint: '밝은 바탕 · 밝은 곳에서 볼 때' }
]

export function FirstRun() {
  const [picked, setPicked] = useState<ThemeName>('dark')
  // 못 읽은 파일 알림은 여기서도 보인다. 닫지 않은 것은 앱 화면에서 이어서 보여준다
  const problems = useData((s) => s.problems)
  const toasts = problems.map((problem, index) => ({ id: String(index), tone: 'error' as const, ...problem }))

  // 고르면 바로 그 테마로 보인다. 저장은 [계속]에서
  useEffect(() => {
    document.documentElement.dataset.theme = picked
    window.api.setTheme(picked, false)
  }, [picked])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    goHome()
    changeSettings(() => ({ general: { theme: picked } }))
    recoverFocus()
  }

  return (
    <div className="flex h-screen flex-col">
      {/* 왼쪽 여백은 맥 창 버튼 자리 */}
      <header className="flex h-header-height flex-none items-center gap-2 border-b border-line bg-surface pl-24 [-webkit-app-region:drag]">
        <Logo />
        <span className="text-heading">InfraDesk</span>
      </header>
      <main className="flex min-h-0 flex-1 overflow-auto p-6">
        <form onSubmit={submit} className="m-auto flex w-full max-w-180 flex-col gap-7">
          <div className="flex flex-col items-center gap-2 text-center">
            <LogoTile />
            <h1 className="mt-2 text-title">InfraDesk에 오신 걸 환영해요</h1>
            <p className="text-heading font-normal text-ink-secondary">먼저 화면 테마를 골라주세요</p>
          </div>
          <fieldset className="flex flex-wrap gap-4">
            <legend className="sr-only">테마</legend>
            {THEMES.map(({ value, name, hint }) => {
              const checked = picked === value
              return (
                <label
                  key={value}
                  className={cx(
                    'relative flex min-w-0 flex-1 basis-70 cursor-pointer flex-col gap-3.5 rounded-lg border-2 bg-surface p-3.5 has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-accent',
                    checked ? 'border-accent ring-4 ring-accent-soft' : 'border-line'
                  )}
                >
                  <input
                    type="radio"
                    name="theme"
                    value={value}
                    checked={checked}
                    autoFocus={checked}
                    onChange={() => setPicked(value)}
                    aria-labelledby={`theme-${value}`}
                    aria-describedby={`theme-${value}-hint`}
                    className="sr-only"
                  />
                  <ThemePreview theme={value} />
                  <span className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cx(
                        'flex size-5 flex-none items-center justify-center rounded-full',
                        checked ? 'bg-accent text-on-accent' : 'border border-line-control'
                      )}
                    >
                      {checked && <Check className="size-3" strokeWidth={3} />}
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span id={`theme-${value}`} className="text-heading">
                        {name}
                      </span>
                      <span id={`theme-${value}-hint`} className="text-body text-ink-muted">
                        {hint}
                      </span>
                    </span>
                  </span>
                </label>
              )
            })}
          </fieldset>
          <div className="flex flex-col items-center gap-2.5">
            <Button type="submit" variant="primary" className="w-28">
              계속
            </Button>
            <p className="text-small text-ink-muted">나중에 설정 → 일반에서 언제든 바꿀 수 있어요</p>
            {window.api.testData && <p className="text-small text-warning">시험용 데이터</p>}
          </div>
        </form>
      </main>
      <div className="fixed right-4 bottom-4 z-30">
        <ToastStack
          toasts={toasts}
          onDismiss={(id) => useData.setState({ problems: problems.filter((_, index) => String(index) !== id) })}
        />
      </div>
    </div>
  )
}
