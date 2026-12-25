// 서버 추가의 연결 확인. 입력 자리를 대신한다
import { useEffect, useRef } from 'react'
import { useData } from '../../stores/data'
import { Button } from '../../components/ui/Button'
import type { CheckStep, DraftAuth } from '../../../../shared/models'
import { CheckSteps } from '../check/CheckSteps'
import { announce } from '../check/text'
import { authLabel } from './authLabel'
import { editInput, groupOf, manualDraft, saveManual, startCheck, trustHost, useAdd, type Field } from './store'

/** 실패한 단계에서 고칠 만한 칸. main이 원인을 알면 그 칸 */
function fixField({ id: step, fix }: CheckStep, auth: DraftAuth['kind']): Field {
  if (fix) return fix
  if (step === 'auth') return auth === 'password' ? 'password' : auth === 'key' ? 'key' : 'user'
  return ({ dns: 'host', port: 'port', 'host-key': 'host', facts: 'name' } as const)[step]
}

/** "확인 없이 저장"했을 때 목록에 보일 상태. main의 판단과 같게 */
const savedAs = (failed: CheckStep): string =>
  failed.reason === 'tailscale-off' ? 'Tailscale 꺼짐' : failed.id === 'auth' && !failed.down ? '인증 실패' : '응답 없음'

export function CheckPanel() {
  const check = useAdd((s) => s.manual.check)
  const saving = useAdd((s) => s.manual.saving)
  const saveError = useAdd((s) => s.manual.saveError)
  const keys = useData((s) => s.keys)
  const groups = useData((s) => s.groups)
  const draft = check?.draft ?? manualDraft()
  const result = check?.result ?? 'running'
  const failed = check?.steps.find((s) => s.state === 'failed')
  const blocked = Boolean(failed?.blocked)
  const again = useRef<HTMLButtonElement>(null)

  // 저장이 거절되면 [확인 없이 저장]이 사라질 수 있어서 포커스를 [다시 확인]으로
  useEffect(() => {
    if (saveError) again.current?.focus()
  }, [saveError])

  const back = (): void => editInput(failed ? fixField(failed, draft.auth.kind) : null)
  const groupName = groups.find((g) => g.id === groupOf(draft.groupId))?.name

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-surface px-4.5 py-2.5">
        <span title={draft.name} className="max-w-60 truncate text-body-strong">
          {draft.name}
        </span>
        <span className="text-body text-ink-secondary">{groupName} 그룹</span>
        <span title={authLabel(draft.auth, keys)} className="min-w-0 flex-1 truncate text-body text-ink-secondary">
          {authLabel(draft.auth, keys)}
        </span>
        <Button variant="ghost" size="sm" onClick={back}>
          입력 고치기
        </Button>
      </div>

      <p aria-live="polite" className="sr-only">
        {announce(check)}
      </p>
      <CheckSteps draft={draft} check={check} onTrust={trustHost} onCancel={back} />

      {saveError && (
        <p role="alert" className="text-right text-small text-danger">
          {saveError.message}
        </p>
      )}
      {(result === 'failed' || saveError) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {failed && !blocked && !saveError && (
            <p className="mr-auto text-small text-ink-muted">확인 없이 저장하면 목록에 "{savedAs(failed)}"{savedAs(failed) === '인증 실패' ? '로' : '으로'} 들어가요</p>
          )}
          <Button onClick={back}>입력 고치기</Button>
          {check && (
            <>
              {!blocked && saveError?.code !== 'check-expired' && saveError?.code !== 'host-key-changed' && (
                <Button aria-disabled={saving} onClick={() => void saveManual(check.id)}>
                  확인 없이 저장
                </Button>
              )}
              <Button ref={again} variant="primary" data-check-start onClick={() => void startCheck()}>
                다시 확인
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
