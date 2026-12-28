// "인증" 상자. 서버 추가와 편집이 같이 쓴다
import { KeyRound, Lock, Plus } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { TailscaleIcon } from '../../components/ui/icons'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Select } from '../../components/ui/Select'
import { useData, whenData } from '../../stores/data'
import { KeyDialog } from '../keys/KeyDialog'
import type { AuthKind } from './authKind'
import { Panel } from './parts'
import { focusLate } from '../../lib/focus'
import { thisComputer } from '../../lib/osText'

const AUTH_HINTS = {
  agent: `${thisComputer}의 ssh-agent나 1Password에 등록해 둔 키로 로그인해요. 키 파일을 고르지 않아도 돼요`,
  'tailscale-ssh': '키 없이 Tailscale이 인증해요. check 모드면 처음 연결할 때 브라우저에서 한 번 더 로그인해요'
}

export function AuthFields({
  authKind,
  onAuthKind,
  keyId,
  onKey,
  password,
  onPassword,
  errors,
  passwordHint,
  recommend,
  keyNote,
  agent,
  notes = {}
}: {
  authKind: AuthKind
  onAuthKind: (kind: AuthKind) => void
  /** 지금 고른 키 */
  keyId: string
  onKey: (id: string) => void
  password: string
  onPassword: (value: string) => void
  errors: { key?: string; password?: string }
  passwordHint: string
  /** 키 파일에 "추천" 표시 */
  recommend?: boolean
  keyNote?: string
  /** ssh-agent일 때 안내 대신 보일 것 */
  agent?: ReactNode
  notes?: Partial<Record<'method' | 'key' | 'password', ReactNode>>
}) {
  const keys = useData((s) => s.keys)
  const [adding, setAdding] = useState(false)
  const keyField = useRef<HTMLDivElement>(null)

  return (
    <Panel title="인증">
      <div data-field="method">
        <SegmentedControl
          label="인증 방식"
          value={authKind}
          onValueChange={onAuthKind}
          options={[
            { value: 'key', label: '키 파일', icon: <KeyRound />, badge: recommend ? <Badge tone="accent">추천</Badge> : undefined },
            { value: 'agent', label: 'ssh-agent' },
            { value: 'password', label: '비밀번호', icon: <Lock /> },
            { value: 'tailscale-ssh', label: 'Tailscale SSH', icon: <TailscaleIcon /> }
          ]}
        />
        {notes.method}
      </div>
      {authKind === 'key' && (
        <div ref={keyField} data-field="key" className="flex flex-col gap-1.5">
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
                onValueChange={onKey}
                options={keys.map((k) => ({ value: k.id, label: `${k.name} · ${k.type}` }))}
              />
              <Button className="mt-5.5" icon={<Plus />} onClick={() => setAdding(true)}>
                키 추가
              </Button>
            </div>
          )}
          {notes.key}
          {keyNote && <p className="text-small text-ink-muted">{keyNote}</p>}
        </div>
      )}
      {authKind === 'password' && (
        <div data-field="password">
          <PasswordInput
            label="비밀번호"
            revealLabel="비밀번호 보기"
            hint={passwordHint}
            value={password}
            error={errors.password}
            onChange={(event) => onPassword(event.target.value)}
          />
          {notes.password}
        </div>
      )}
      {authKind === 'agent' && (agent ?? <p className="text-body text-ink-muted">{AUTH_HINTS.agent}</p>)}
      {authKind === 'tailscale-ssh' && <p className="text-body text-ink-muted">{AUTH_HINTS['tailscale-ssh']}</p>}

      {adding && (
        <KeyDialog
          onClose={() => setAdding(false)}
          onAdded={(key) => {
            onKey(key.id)
            setAdding(false)
            // 처음 추가하면 누르던 버튼이 사라진다. 창이 포커스를 돌려준 뒤에 키 선택으로 옮긴다
            void whenData((d) => d.keys.some((k) => k.id === key.id)).then(() =>
              window.setTimeout(() => focusLate(keyField.current?.querySelector<HTMLElement>('[role=combobox]')), 50)
            )
          }}
        />
      )}
    </Panel>
  )
}
