// 키 추가 창. 서버 추가와 설정 → 서버 & 연결이 같이 쓴다. 열 때마다 새로 만든다
import { Check, Lock, TriangleAlert } from 'lucide-react'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { KeyInspection, SshKey } from '../../../../shared/models'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Modal } from '../../components/ui/Modal'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { TextInput } from '../../components/ui/TextInput'
import { afterPointer } from '../../lib/pointer'
import { useData } from '../../stores/data'

type Errors = Partial<Record<'path' | 'passphrase' | 'name', string>>

const ERROR_FIELDS: Record<string, keyof Errors> = {
  'not-found': 'path',
  'duplicate-path': 'path',
  'passphrase-required': 'passphrase',
  'wrong-passphrase': 'passphrase',
  'invalid-name': 'name',
  'duplicate-name': 'name'
}

/** 파일 이름에서 확장자를 뺀 것 */
const nameFrom = (path: string): string => (path.split('/').at(-1) ?? '').replace(/(?<=.)\.(key|pem)$/, '')

export function KeyDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (key: SshKey) => void }) {
  const [path, setPath] = useState('')
  const [found, setFound] = useState<KeyInspection | null>(null)
  const [fixMode, setFixMode] = useState(false)
  const [moveToSsh, setMoveToSsh] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [savePassphrase, setSavePassphrase] = useState(false)
  const [name, setName] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const form = useRef<HTMLFormElement>(null)
  /** 사용자가 이름을 고쳤으면 다시 채우지 않는다 */
  const nameEdited = useRef(false)
  /** 늦게 온 앞 경로의 결과를 버린다 */
  const latest = useRef(0)
  const inspected = useRef('')
  const adding = useRef(false)

  const focusError = (field: keyof Errors): void => {
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[data-field=${field}] input`)?.focus())
  }

  const fail = (next: Errors): void => {
    setErrors(next)
    const field = (['path', 'passphrase', 'name'] as const).find((f) => next[f])
    if (field) focusError(field)
  }

  const inspect = async (value: string): Promise<KeyInspection | null> => {
    const target = value.trim()
    if (target === inspected.current) return found
    inspected.current = target
    const request = ++latest.current
    setFound(null)
    setFixMode(false)
    setMoveToSsh(false)
    setPassphrase('')
    setSavePassphrase(false)
    setErrors({})
    if (!target) return null
    if (!nameEdited.current) setName(nameFrom(target))
    const result = await api.keys.inspect(target)
    if (request !== latest.current) return null
    if (!result.ok) {
      setErrors({ path: result.message })
      return null
    }
    setFound(result.value)
    return result.value
  }

  const pick = async (): Promise<void> => {
    const picked = await api.keys.pickFile()
    if (!picked) return
    setPath(picked)
    void inspect(picked)
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    // 창 밖의 서버 추가 form까지 제출되지 않게
    event.stopPropagation()
    if (adding.current) return
    if (!path.trim()) return fail({ path: '키 파일을 골라주세요' })
    adding.current = true
    try {
      const checked = path.trim() === inspected.current ? found : await inspect(path)
      if (!checked) return focusError('path')
      const next: Errors = {}
      if (checked.encrypted && !passphrase) next.passphrase = '키 암호를 넣어주세요'
      if (!name.trim()) next.name = '이름을 넣어주세요'
      else if (useData.getState().keys.some((k) => k.name.toLowerCase() === name.trim().toLowerCase())) {
        next.name = '같은 이름의 키가 있어요'
      }
      if (next.passphrase || next.name) return fail(next)
      const result = await api.keys.add({
        path: path.trim(),
        name: name.trim(),
        passphrase: checked.encrypted ? passphrase : undefined,
        savePassphrase,
        fixMode,
        moveToSsh
      })
      if (!result.ok) return fail({ [ERROR_FIELDS[result.code] ?? 'path']: result.message })
      onAdded(result.value)
    } finally {
      adding.current = false
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="키 추가"
      actions={
        <>
          <Button onClick={onClose}>취소</Button>
          <Button type="submit" form="key-form" variant="primary">
            키 추가
          </Button>
        </>
      }
    >
      <form id="key-form" ref={form} onSubmit={(event) => void submit(event)} className="flex flex-col gap-3" noValidate>
        <div className="flex items-start gap-2" data-field="path">
          <TextInput
            label="파일"
            mono
            className="flex-1"
            value={path}
            error={errors.path}
            placeholder="~/.ssh/id_ed25519"
            onChange={(event) => setPath(event.target.value)}
            // 결과가 나타나면 아래 버튼이 밀리니, 누르는 중이면 누른 뒤에
            onBlur={() => afterPointer(() => void inspect(path))}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || path.trim() === inspected.current) return
              event.preventDefault()
              void inspect(path)
            }}
          />
          <Button className="mt-5.5" onClick={() => void pick()}>
            {found ? '다른 파일' : '파일 고르기'}
          </Button>
        </div>

        {found && (
          <>
            <ul aria-live="polite" className="divide-y divide-line rounded-md border border-line bg-bg">
              <Line icon={<Check className="text-success" />}>
                OpenSSH 개인 키 · {found.type} · <code className="text-code break-all text-ink-secondary">{found.fingerprint}</code>
              </Line>
              {found.tooOpen ? (
                <Fix
                  on={fixMode}
                  warning={`권한이 ${found.mode}라 다른 사용자도 읽을 수 있어요`}
                  planned="추가할 때 600으로 고쳐요"
                  action="600으로 고치기"
                  onToggle={() => setFixMode(!fixMode)}
                />
              ) : (
                <Line icon={<Check className="text-success" />}>권한이 {found.mode}이에요</Line>
              )}
              {found.inDownloads && (
                <Fix
                  on={moveToSsh}
                  warning="다운로드 폴더에 있어요"
                  planned="추가할 때 ~/.ssh로 옮겨요"
                  action="~/.ssh로 옮기기"
                  onToggle={() => setMoveToSsh(!moveToSsh)}
                />
              )}
              <Line icon={<Lock className="text-ink-muted" />}>{found.encrypted ? '암호가 걸린 키예요' : '암호가 없는 키예요'}</Line>
            </ul>
            {found.encrypted && (
              <div className="flex flex-col gap-2" data-field="passphrase">
                <PasswordInput
                  label="키 암호 (passphrase)"
                  revealLabel="키 암호 보기"
                  value={passphrase}
                  error={errors.passphrase}
                  onChange={(event) => {
                    setPassphrase(event.target.value)
                    setErrors((e) => ({ ...e, passphrase: undefined }))
                  }}
                />
                <Checkbox
                  label="키체인에 저장"
                  hint="끄면 앱을 켜 둔 동안만 기억해요"
                  checked={savePassphrase}
                  onCheckedChange={setSavePassphrase}
                />
              </div>
            )}
          </>
        )}

        <div data-field="name">
          <TextInput
            label="이름"
            value={name}
            error={errors.name}
            onChange={(event) => {
              nameEdited.current = true
              setName(event.target.value)
              setErrors((e) => ({ ...e, name: undefined }))
            }}
          />
        </div>
      </form>
    </Modal>
  )
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-h-10 items-center gap-2.5 px-3 py-1.5 text-body [&>svg]:size-3.5 [&>svg]:flex-none">
      {icon}
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  )
}

/** 누르면 표시만 하고 실제로는 [키 추가] 때 한다 */
function Fix({
  on,
  warning,
  planned,
  action,
  onToggle
}: {
  on: boolean
  warning: string
  planned: string
  action: string
  onToggle: () => void
}) {
  return (
    <li className="flex min-h-10 items-center gap-2.5 px-3 py-1.5 text-body">
      {on ? <Check className="size-3.5 flex-none text-success" /> : <TriangleAlert className="size-3.5 flex-none text-warning" />}
      <span className="min-w-0 flex-1">{on ? planned : warning}</span>
      <Button size="sm" onClick={onToggle}>
        {on ? '되돌리기' : action}
      </Button>
    </li>
  )
}
