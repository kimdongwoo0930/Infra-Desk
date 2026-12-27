// tmux가 없어 일반 셸로 연 탭 위의 띠: 설치를 권하고, 터미널에 입력하고, 생기면 다시 열기를 권한다
import { Check, Lock, RotateCw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import type { InstallResult, PackageManager, TmuxInstall } from '../../../../shared/models'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'
import { tmuxMinVersion } from '../../../../shared/config/terminal'
import { features } from '../../api'
import { Button } from '../../components/ui/Button'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { cx } from '../../components/ui/cx'
import { OffReason } from '../../components/ui/OffReason'
import { useData } from '../../stores/data'
import { useUi } from '../../stores/ui'

/** offer: 권함 / typed: 입력함 / slow: 입력했는데 아직 안 보임 / ready·old: 확인한 결과 / hidden: 이 셸에서는 닫음 */
export type BandStep = 'offer' | 'typed' | 'slow' | 'hidden' | InstallResult

const MANAGER: Record<PackageManager, string> = { apt: 'apt', dnf: 'dnf', yum: 'yum', apk: 'apk', brew: 'Homebrew' }

interface Props {
  serverId: string
  install: Extract<TmuxInstall, { ok: true }>
  step: BandStep
  /** 전체 화면 프로그램이 떠 있으면 명령이 그 프로그램에 들어간다 */
  fullScreen: boolean
  onStep(step: BandStep): void
  /** [다음에]·[나중에]·[닫기]로 띠를 없앴다 */
  onDismiss(): void
  onInstall(): void
  onReopen(): void
}

export function TmuxBand({ serverId, install, step, fullScreen, onStep, onDismiss, onInstall, onReopen }: Props) {
  const suggest = useData((s) => s.settings?.terminal.suggestTmux ?? DEFAULT_SETTINGS.terminal.suggestTmux)
  const later = useUi((s) => Boolean(s.tmuxLater[serverId]))
  const [asking, setAsking] = useState(false)
  if (!features.tmuxInstall || !suggest || step === 'hidden' || (step === 'offer' && later)) return null
  const hide = (): void => {
    onStep('hidden')
    onDismiss()
  }
  // brew와 root의 명령에는 sudo가 없다
  const asksPassword = install.command.includes('sudo ')
  const full = fullScreen ? '전체 화면 프로그램을 끝낸 뒤에 할 수 있어요' : undefined
  const [title, detail] = {
    offer: ['이 서버에 tmux가 없어서 일반 셸로 열었어요', '연결이 끊기면 이 화면과 실행 중인 명령이 사라져요'],
    typed: ['터미널에 입력했어요', 'Enter를 누르면 설치해요. 끝나면 여기서 알려드려요'],
    // Enter를 아직 안 누른 사람에게도 맞는 말로
    slow: ['아직 tmux가 보이지 않아요', '설치 중이면 기다려 주세요. 안 됐으면 다시 해 보세요'],
    ready: ['tmux를 설치했어요', 'tmux로 다시 열면 끊겨도 이어서 볼 수 있어요. 지금 셸은 닫혀요'],
    old: [`설치한 tmux가 ${tmuxMinVersion.join('.')}보다 낮아서 일반 셸로 계속 써요`, '']
  }[step]

  return (
    <div role="status" className="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-b border-line bg-surface px-4 py-2.5">
      <span aria-hidden="true" className={cx('flex size-7 flex-none items-center justify-center rounded-full [&_svg]:size-3.5', step === 'ready' ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning')}>
        {step === 'ready' ? <Check /> : <TriangleAlert />}
      </span>
      <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-0.5">
        <span className="font-semibold">{title}</span>
        {detail && <span className="text-small text-ink-secondary">{detail}</span>}
      </div>
      <div className="flex gap-2">
        {step === 'offer' && (
          <>
            <OffReason reason={full}>
              <Button variant="primary" onClick={() => setAsking(true)}>
                tmux 설치
              </Button>
            </OffReason>
            <Button
              variant="ghost"
              onClick={() => {
                useUi.setState((s) => ({ tmuxLater: { ...s.tmuxLater, [serverId]: true } }))
                onDismiss()
              }}
            >
              다음에
            </Button>
          </>
        )}
        {step === 'ready' && (
          <>
            <Button variant="primary" onClick={onReopen}>
              <RotateCw aria-hidden="true" className="size-3.5" />
              tmux로 다시 열기
            </Button>
            <Button variant="ghost" onClick={hide}>
              나중에
            </Button>
          </>
        )}
        {step === 'slow' && (
          <OffReason reason={full}>
            <Button onClick={() => setAsking(true)}>다시 설치</Button>
          </OffReason>
        )}
        {(step === 'typed' || step === 'slow' || step === 'old') && (
          <Button variant="ghost" onClick={hide}>
            닫기
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={asking}
        title="tmux를 설치할까요?"
        description={
          <div className="flex flex-col gap-3">
            <p>{MANAGER[install.manager]}로 설치해요. 아래 명령을 이 터미널에 입력해요. Enter를 누르면 실행돼요.</p>
            <code className="block rounded-md border border-line bg-bg px-3 py-2.5 font-mono text-small break-words text-ink">{install.command}</code>
            {/* 도는 프로그램이 있으면 명령이 셸이 아니라 그 프로그램에 들어간다 */}
            <p className="text-small text-ink-secondary">실행 중인 프로그램이 있으면 끝낸 뒤에 눌러 주세요</p>
            {asksPassword && (
              <p className="flex items-start gap-2 text-small text-ink-muted">
                <Lock aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                sudo 비밀번호를 물으면 터미널에 직접 입력해 주세요. 앱은 비밀번호를 보거나 저장하지 않아요
              </p>
            )}
          </div>
        }
        cancelLabel="취소"
        confirmLabel="터미널에 입력"
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false)
          // 창을 띄운 사이에 전체 화면이 됐다
          if (!fullScreen) onInstall()
        }}
      />
    </div>
  )
}
