// 아직 저장하지 않은 값의 연결 확인. 입력 자리를 대신한다. 서버 추가와 편집이 같이 쓴다
import { useEffect, useRef } from 'react'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import type { CheckStep, ConnectionCheck, DraftAuth } from '../../../../shared/models'
import { CheckSteps } from './CheckSteps'
import { announce } from './text'

export type FixField = 'name' | 'host' | 'port' | 'user' | 'method' | 'password' | 'key'

/** 실패한 단계에서 고칠 만한 칸. main이 원인을 알면 그 칸 */
function fixField({ id: step, fix }: CheckStep, auth: DraftAuth['kind']): FixField {
  if (fix) return fix
  if (step === 'auth') return auth === 'password' ? 'password' : auth === 'key' ? 'key' : 'user'
  return ({ dns: 'host', port: 'port', 'host-key': 'host', facts: 'name' } as const)[step]
}

export function DraftCheck({
  draft,
  check,
  groupName,
  authText,
  saving,
  saveError,
  onBack,
  onTrust,
  onRetry,
  onSaveAnyway,
  failedNote,
  blockedNote
}: {
  draft: ConnectionCheck['draft']
  check: ConnectionCheck | null
  groupName: string | undefined
  authText: string
  saving: boolean
  saveError: { code: string; message: string } | null
  onBack: (focus: FixField | null) => void
  onTrust: (checkId: string) => void
  onRetry: () => void
  onSaveAnyway: (checkId: string) => void
  /** 확인 없이 저장하면 어떻게 되는지 */
  failedNote?: (failed: CheckStep) => string
  /** 지문이 막혔을 때 [확인 없이 저장]을 꺼 두고 말풍선으로 말한다. 없으면 버튼을 뺀다 */
  blockedNote?: string
}) {
  const result = check?.result ?? 'running'
  const failed = check?.steps.find((s) => s.state === 'failed')
  const blocked = Boolean(failed?.blocked)
  const again = useRef<HTMLButtonElement>(null)

  // 저장이 거절되면 [확인 없이 저장]이 사라질 수 있어서 포커스를 [다시 확인]으로
  useEffect(() => {
    if (saveError) again.current?.focus()
  }, [saveError])

  const back = (): void => onBack(failed ? fixField(failed, draft.auth.kind) : null)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-surface px-4.5 py-2.5">
        <span title={draft.name} className="max-w-60 truncate text-body-strong">
          {draft.name}
        </span>
        <span className="text-body text-ink-secondary">{groupName} 그룹</span>
        <span title={authText} className="min-w-0 flex-1 truncate text-body text-ink-secondary">
          {authText}
        </span>
        <Button variant="ghost" size="sm" onClick={back}>
          입력 고치기
        </Button>
      </div>

      <p aria-live="polite" className="sr-only">
        {announce(check)}
      </p>
      <CheckSteps draft={draft} check={check} onTrust={onTrust} onCancel={back} />

      {saveError && (
        <p role="alert" className="text-right text-small text-danger">
          {saveError.message}
        </p>
      )}
      {(result === 'failed' || saveError) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {failed && !blocked && !saveError && failedNote && <p className="mr-auto text-small text-ink-muted">{failedNote(failed)}</p>}
          <Button onClick={back}>입력 고치기</Button>
          {check && (
            <>
              {(!blocked || blockedNote) && saveError?.code !== 'check-expired' && saveError?.code !== 'host-key-changed' && (
                <OffReason reason={blocked ? blockedNote : undefined}>
                  <Button aria-disabled={saving} onClick={() => onSaveAnyway(check.id)}>
                    확인 없이 저장
                  </Button>
                </OffReason>
              )}
              <Button ref={again} variant="primary" data-check-start onClick={onRetry}>
                다시 확인
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
