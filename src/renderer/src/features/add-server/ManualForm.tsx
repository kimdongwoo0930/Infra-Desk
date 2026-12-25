// 직접 입력
import type { BlockReason } from '../../../../shared/models'
import { Check, KeyRound, Lock, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { features } from '../../api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { TailscaleIcon } from '../../components/ui/icons'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Select } from '../../components/ui/Select'
import { TextInput } from '../../components/ui/TextInput'
import { focusField, mayTakeFocus } from '../../lib/focus'
import { osText } from '../../lib/osText'
import { useData, whenData } from '../../stores/data'
import { closeAddServer } from '../../stores/ui'
import { KeyDialog } from '../keys/KeyDialog'
import { GroupSelect } from './GroupSelect'
import { useGrab } from './useGrab'
import { blockedReason, patchManual, saveManual, selectedKey, startCheck, useAdd, type Field, type Manual } from './store'
import { nameMaxChars } from '../../../../shared/config/limits'

const AUTH_HINTS = {
  agent: '이 PC의 ssh-agent나 1Password에 등록해 둔 키로 로그인해요. 키 파일을 고르지 않아도 돼요',
  'tailscale-ssh': '키 없이 Tailscale이 인증해요. check 모드면 처음 연결할 때 브라우저에서 한 번 더 로그인해요'
}

/** 고치면 그 칸의 오류는 사라진다 */
const edit = (field: Field, patch: Partial<Manual>): void =>
  patchManual({ ...patch, errors: { ...useAdd.getState().manual.errors, [field]: undefined } })

/** 막은 주소에서 [확인 없이 저장]이 꺼진 이유 */
const BLOCKED_NOTES: Record<BlockReason, string> = {
  'changed-app': '전에 신뢰한 키와 달라서 막은 주소예요',
  'changed-known': 'known_hosts의 키와 달라서 막은 주소예요',
  revoked: 'known_hosts에서 취소한 키라서 막은 주소예요',
  'stored-broken': '저장된 지문의 형식이 잘못돼서 막은 주소예요',
  'changed-while-trusting': '서버의 지문이 달라져서 막은 주소예요'
}

export function ManualForm() {
  const manual = useAdd((s) => s.manual)
  const keys = useData((s) => s.keys)
  const seconds = useData((s) => s.settings?.servers.checkTimeoutSec)
  const [adding, setAdding] = useState(false)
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
      <Panel title="연결">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-60" data-field="name">
            <TextInput
              label="서버 이름"
              maxLength={nameMaxChars}
              hint="왼쪽 목록에 보이는 이름이에요"
              value={manual.name}
              error={errors.name}
              onChange={(event) => edit('name', { name: event.target.value })}
            />
          </div>
          <div className="min-w-0 flex-1 basis-60" data-field="group">
            <GroupSelect method="manual" error={errors.group} />
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-3 basis-80" data-field="host">
            <TextInput
              label="주소"
              mono
              hint={twin ? `같은 주소와 사용자로 추가한 서버가 있어요 (${twin.name})` : 'IP, 도메인, Tailscale 이름'}
              value={manual.host}
              error={errors.host}
              onChange={(event) => edit('host', { host: event.target.value })}
            />
          </div>
          <div className="min-w-0 flex-1 basis-30" data-field="port">
            <TextInput
              label="포트"
              mono
              inputMode="numeric"
              value={manual.port}
              error={errors.port}
              onChange={(event) => edit('port', { port: event.target.value })}
            />
          </div>
        </div>
        {reason && (
          <p id="blocked-note" className="text-small text-danger">
            {BLOCKED_NOTES[reason]}. 주소나 포트를 고쳐야 확인 없이 저장할 수 있어요
          </p>
        )}
        <div className="w-1/2 min-w-60" data-field="user">
          <TextInput
            label="사용자"
            mono
            value={manual.user}
            error={errors.user}
            hint="Ubuntu는 ubuntu, Oracle Linux는 opc"
            onChange={(event) => edit('user', { user: event.target.value })}
          />
        </div>
      </Panel>

      <Panel title="인증">
        <div data-field="method">
          <SegmentedControl
            label="인증 방식"
            value={manual.authKind}
            onValueChange={(authKind) => patchManual({ authKind, errors: { ...errors, key: undefined, password: undefined } })}
            options={[
              { value: 'key', label: '키 파일', icon: <KeyRound />, badge: <Badge tone="accent">추천</Badge> },
              { value: 'agent', label: 'ssh-agent' },
              { value: 'password', label: '비밀번호', icon: <Lock /> },
              { value: 'tailscale-ssh', label: 'Tailscale SSH', icon: <TailscaleIcon /> }
            ]}
          />
        </div>
        {manual.authKind === 'key' && (
          <div data-field="key" className="flex flex-col gap-1.5">
            {keys.length === 0 ? (
              <>
                <span className="text-label text-ink-secondary">키</span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-body text-ink-muted">추가한 키가 없어요</span>
                  <Button icon={<Plus />} onClick={() => setAdding(true)}>
                    키 추가
                  </Button>
                </div>
                {errors.key && <p role="alert" className="text-small text-danger">{errors.key}</p>}
              </>
            ) : (
              <div className="flex items-start gap-2">
                <Select
                  label="키"
                  className="flex-1"
                  error={errors.key}
                  value={keyId}
                  onValueChange={(next) => edit('key', { keyId: next })}
                  options={keys.map((k) => ({ value: k.id, label: `${k.name} · ${k.type.split(' ')[0]!.toLowerCase()}` }))}
                />
                <Button className="mt-5.5" icon={<Plus />} onClick={() => setAdding(true)}>
                  키 추가
                </Button>
              </div>
            )}
            <p className="text-small text-ink-muted">키 내용은 복사하지 않고 파일 경로만 기억해요</p>
          </div>
        )}
        {manual.authKind === 'password' && (
          <div data-field="password">
            <PasswordInput
              label="비밀번호"
              revealLabel="비밀번호 보기"
              hint={osText.passwordHint}
              value={manual.password}
              error={errors.password}
              onChange={(event) => edit('password', { password: event.target.value })}
            />
          </div>
        )}
        {(manual.authKind === 'agent' || manual.authKind === 'tailscale-ssh') && (
          <p className="text-body text-ink-muted">{AUTH_HINTS[manual.authKind]}</p>
        )}
      </Panel>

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

      {adding && (
        <KeyDialog
          onClose={() => setAdding(false)}
          onAdded={(key) => {
            edit('key', { keyId: key.id })
            setAdding(false)
            // 처음 추가하면 누르던 버튼이 사라진다. 창이 포커스를 돌려준 뒤에 키 선택으로 옮긴다
            void whenData((d) => d.keys.some((k) => k.id === key.id)).then(() =>
              window.setTimeout(() => form.current?.querySelector<HTMLElement>('[data-field=key] [role=combobox]')?.focus(), 50)
            )
          }}
        />
      )}
    </form>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5">
      <h2 className="text-heading">{title}</h2>
      {children}
    </section>
  )
}
