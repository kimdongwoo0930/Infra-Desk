// 키 추가 창. 서버 추가와 설정 → 서버 & 연결이 같이 쓴다. 열 때마다 새로 만든다
import { Check, Lock, Minus, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { type KeyInspection, type SshKey } from '../../../../shared/models'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Modal } from '../../components/ui/Modal'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { TextInput } from '../../components/ui/TextInput'
import { focusField } from '../../lib/focus'
import { osText } from '../../lib/osText'
import { afterPointer } from '../../lib/pointer'
import { useData } from '../../stores/data'
import { nameMaxChars } from '../../../../shared/config/limits'
import { busyTextDelayMs } from '../../config/notices'

type Errors = Partial<Record<'path' | 'passphrase' | 'name', string>>

const ERROR_FIELDS: Record<string, keyof Errors> = {
  'not-found': 'path',
  'duplicate-path': 'path',
  'passphrase-required': 'passphrase',
  'wrong-passphrase': 'passphrase',
  'no-encryption': 'passphrase',
  'invalid-name': 'name',
  'duplicate-name': 'name'
}

const FORMATS: Record<KeyInspection['format'], string> = { openssh: 'OpenSSH', pem: 'PEM', ppk: 'PuTTY' }

/** 파일 이름에서 확장자를 뺀 것 */
const nameFrom = (path: string): string =>
  (path.split(/[\\/]/).at(-1) ?? '').replace(/(?<=.)\.(key|pem)$/, '').slice(0, nameMaxChars)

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
  /** 지금 검사한 경로와 그 결과. 검사 중에 [키 추가]를 눌러도 같은 결과를 기다린다 */
  const inspected = useRef<{ path: string; result: Promise<KeyInspection | null> }>({ path: '', result: Promise.resolve(null) })
  /** 화면에 결과를 보여준 경로. 못 본 경고를 두고 추가하지 않는다 */
  const shown = useRef('')
  const twin = useData((s) => s.keys.find((k) => found?.fingerprint && k.fingerprint === found.fingerprint))
  const adding = useRef(false)
  /** 암호를 푸는 데 오래 걸리는 중 */
  const [unlocking, setUnlocking] = useState(false)
  // 추가하는 중에 창을 닫으면 main에서 푸는 것도 그만둔다
  useEffect(
    () => () => {
      if (adding.current) void api.keys.cancelAdd()
    },
    []
  )

  const focusError = (field: keyof Errors): void => {
    requestAnimationFrame(() => focusField(form.current?.querySelector(`[data-field=${field}]`), 'input'))
  }

  const fail = (next: Errors): void => {
    setErrors(next)
    const field = (['path', 'passphrase', 'name'] as const).find((f) => next[f])
    if (field) focusError(field)
  }

  const run = async (target: string): Promise<KeyInspection | null> => {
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

  const inspect = (value: string): Promise<KeyInspection | null> => {
    const target = value.trim()
    if (target !== inspected.current.path) inspected.current = { path: target, result: run(target) }
    return inspected.current.result
  }

  useEffect(() => {
    shown.current = found ? inspected.current.path : ''
  }, [found])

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
      const seen = shown.current === path.trim()
      const checked = await inspect(path)
      if (!checked) return focusError('path')
      // 처음 나온 결과에 봐야 할 것이 있으면 보여주고 멈춘다
      if (!seen && (checked.encrypted || checked.tooOpen || checked.inDownloads)) {
        window.setTimeout(() => {
          if (checked.encrypted) focusField(form.current?.querySelector('[data-field=passphrase]'), 'input')
          else form.current?.querySelector<HTMLElement>('[data-results]')?.focus()
        }, 50)
        return
      }
      const next: Errors = {}
      if (checked.encrypted && !passphrase) next.passphrase = '키 암호를 넣어주세요'
      // 방금 검사했으면 이름 칸이 아직 다시 그려지기 전이다
      const finalName = (nameEdited.current ? name : nameFrom(path.trim())).trim()
      if (!finalName) next.name = '이름을 넣어주세요'
      else if (useData.getState().keys.some((k) => k.name.toLowerCase() === finalName.toLowerCase())) {
        next.name = '같은 이름의 키가 있어요'
      }
      if (next.passphrase || next.name) return fail(next)
      // 금방 끝나면 띄우지 않는다
      const slow = checked.encrypted ? window.setTimeout(() => setUnlocking(true), busyTextDelayMs) : undefined
      const result = await api.keys.add({
        path: path.trim(),
        name: finalName,
        passphrase: checked.encrypted ? passphrase : undefined,
        savePassphrase,
        fixMode,
        moveToSsh
      }).finally(() => {
        window.clearTimeout(slow)
        setUnlocking(false)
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
          <span role="status" className="mr-auto self-center text-small text-ink-muted">
            {unlocking && '키 암호를 확인하는 중이에요'}
          </span>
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
            hint={twin ? `지문이 같은 키가 이미 있어요 (${twin.name})` : undefined}
            placeholder="~/.ssh/id_ed25519"
            onChange={(event) => {
              setPath(event.target.value)
              setErrors((e) => ({ ...e, path: undefined }))
            }}
            // 결과가 나타나면 아래 버튼이 밀리니, 누르는 중이면 누른 뒤에
            onBlur={() => afterPointer(() => void inspect(path))}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || path.trim() === inspected.current.path) return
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
            <ul tabIndex={-1} data-results aria-live="polite" className="divide-y divide-line rounded-md border border-line bg-bg outline-none">
              <Line icon={<Check className="text-success" />}>
                {FORMATS[found.format]} 개인 키 · {found.type} ·{' '}
                {found.fingerprint ? (
                  <code className="text-code break-all text-ink-secondary">{found.fingerprint}</code>
                ) : (
                  '지문은 암호를 넣고 추가하면 읽어요'
                )}
              </Line>
              {found.tooOpen && found.link ? (
                <Line icon={<TriangleAlert className="text-warning" />}>
                  권한이 {found.mode}예요. 링크 파일이라 여기서 고치지 않아요
                </Line>
              ) : found.tooOpen ? (
                <Fix
                  on={fixMode}
                  warning={`권한이 ${found.mode}라 다른 사용자도 읽을 수 있어요`}
                  planned="추가할 때 600으로 고쳐요"
                  action="600으로 고치기"
                  onToggle={() => setFixMode(!fixMode)}
                />
              ) : found.mode === null ? (
                <Line icon={<Minus className="text-ink-muted" />}>권한은 확인 안 함</Line>
              ) : (
                <Line icon={<Check className="text-success" />}>권한이 {found.mode}이에요</Line>
              )}
              {found.inDownloads && !found.link && (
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
                  label={osText.savePassphrase}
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
            maxLength={nameMaxChars}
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
