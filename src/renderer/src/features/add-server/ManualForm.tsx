// 직접 입력
import { Check } from 'lucide-react'
import { useEffect, useRef, type FormEvent } from 'react'
import { features } from '../../api'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { focusField, mayTakeFocus } from '../../lib/focus'
import { osText } from '../../lib/osText'
import { useData } from '../../stores/data'
import { closeAddServer } from '../../stores/ui'
import { AuthFields } from '../server-form/AuthFields'
import { BLOCKED_NOTES, ConnectionFields } from '../server-form/ConnectionFields'
import { GroupSelect } from './GroupSelect'
import { useGrab } from './useGrab'
import { blockedReason, patchManual, saveManual, selectedKey, startCheck, useAdd, type Field, type Manual } from './store'

/** 고치면 그 칸의 오류는 사라진다 */
const edit = (field: Field, patch: Partial<Manual>): void =>
  patchManual({ ...patch, errors: { ...useAdd.getState().manual.errors, [field]: undefined } })

export function ManualForm() {
  const manual = useAdd((s) => s.manual)
  const seconds = useData((s) => s.settings?.servers.checkTimeoutSec)
  const form = useRef<HTMLFormElement>(null)
  const { errors, focus } = manual

  // 오류가 있거나 확인에서 돌아오면 그 칸으로
  useEffect(() => {
    if (!focus) return
    // 저장이 늦게 실패해 돌아온 때, 다른 칸에 적고 있으면 가져오지 않는다. 인증 방식은 고른 것으로
    if (mayTakeFocus(form.current)) focusField(form.current?.querySelector(`[data-field=${focus}]`), focus === 'method' ? '[data-state=checked]' : undefined)
    patchManual({ focus: null })
  }, [focus])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    void startCheck()
  }

  const keyId = selectedKey(manual.keyId)
  const servers = useData((s) => s.servers)
  const reason = blockedReason(manual.host, manual.port)
  const blocked = Boolean(reason)
  const twin = servers.find(
    (s) => s.host.toLowerCase() === manual.host.trim().toLowerCase() && s.user === manual.user.trim()
  )
  useGrab('main [data-field=name] input')

  return (
    <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <ConnectionFields
        values={manual}
        errors={errors}
        onChange={(field, value) => edit(field, { [field]: value })}
        group={<GroupSelect method="manual" error={errors.group} />}
        hints={{
          name: '왼쪽 목록에 보이는 이름이에요',
          host: twin ? `같은 주소와 사용자로 추가한 서버가 있어요 (${twin.name})` : 'IP, 도메인, Tailscale 이름',
          user: 'Ubuntu는 ubuntu, Oracle Linux는 opc'
        }}
        blocked={
          reason && (
            <p id="blocked-note" className="text-small text-danger">
              {BLOCKED_NOTES[reason]}. 주소나 포트를 고쳐야 확인 없이 저장할 수 있어요
            </p>
          )
        }
      />

      <AuthFields
        authKind={manual.authKind}
        onAuthKind={(authKind) => patchManual({ authKind, errors: { ...errors, key: undefined, password: undefined } })}
        keyId={keyId}
        onKey={(next) => edit('key', { keyId: next })}
        password={manual.password}
        onPassword={(password) => edit('password', { password })}
        errors={errors}
        passwordHint={osText.passwordHint}
        keyNote="키 내용은 복사하지 않고 파일 경로만 기억해요"
        recommend
      />

      <div className="flex flex-wrap items-center gap-2">
        <p id="check-note" className="mr-auto text-small text-ink-muted">
          {features.connectionCheck
            ? `저장하기 전에 연결을 한 번 확인해요 (단계마다 ${seconds}초)`
            : '연결 확인은 아직 할 수 없어요'}
        </p>
        <Button variant="ghost" onClick={closeAddServer}>
          취소
        </Button>
        <Button
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-45"
          aria-disabled={blocked}
          aria-describedby={blocked ? 'blocked-note' : undefined}
          onClick={() => void saveManual()}
        >
          확인 없이 저장
        </Button>
        <OffReason reason={features.connectionCheck ? undefined : '연결 확인은 아직 할 수 없어요'}>
          <Button type="submit" variant="primary" icon={<Check />} aria-describedby="check-note">
            연결 확인 후 저장
          </Button>
        </OffReason>
      </div>
    </form>
  )
}
