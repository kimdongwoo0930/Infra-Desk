// 관리자 권한으로 열기·저장의 창 (design/screens/FileSudo). 비밀번호는 칸에만 있고, 보내자마자 비운다
import { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { adminIdleMs, adminMaxMs, sshDefaultPort, sudoPasswordMaxChars } from '../../../../shared/config/limits'
import { minuteMs } from '../../../../shared/config/time'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { useData } from '../../stores/data'
import { useSudo, type SudoAsk, type WorkVerb } from './ask'

const WORK: Record<WorkVerb, { title: string; button: string; body: string }> = {
  create: { title: '관리자 권한으로 만들까요?', button: '관리자 권한으로 만들기', body: '일반 권한으로는 만들 수 없어요.' },
  rename: { title: '관리자 권한으로 이름을 바꿀까요?', button: '관리자 권한으로 바꾸기', body: '일반 권한으로는 바꿀 수 없어요.' },
  paste: { title: '관리자 권한으로 붙여넣을까요?', button: '관리자 권한으로 붙여넣기', body: '일반 권한으로는 붙여넣을 수 없어요.' },
  // 지울 것은 다음 창에서 보고 확인한다
  delete: { title: '관리자 권한이 필요해요', button: '관리자 권한으로 보기', body: '일반 권한으로는 삭제할 수 없어요. 지울 것을 관리자 권한으로 먼저 살펴봐요.' }
}

export function SudoDialog() {
  const asking = useSudo((s) => s.asking)
  // 닫히는 동안에도 글이 남게
  const last = useRef(asking)
  if (asking) last.current = asking
  const shown = last.current
  const cancel = useRef<HTMLButtonElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const submit = useRef<HTMLButtonElement>(null)

  return (
    <DialogFrame
      open={asking !== null}
      onClose={() => asking?.done(false)}
      title={shown?.work ? WORK[shown.work].title : shown?.save ? '관리자 권한으로 저장할까요?' : '관리자 권한으로 열까요?'}
      className="w-110"
      // 저장은 방금 ⌘S를 누른 사람이라 Enter가 저장이게. 말없이 취소되면 저장된 줄 안다
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        ;(password.current ?? (asking?.save || asking?.work ? submit.current : cancel.current))?.focus()
      }}
    >
      {shown && <Body key={shown.serverId + (shown.save?.path ?? '')} ask={shown} cancel={cancel} password={password} confirm={submit} />}
    </DialogFrame>
  )
}

function Body({ ask, cancel, password, confirm }: { ask: SudoAsk; cancel: React.RefObject<HTMLButtonElement | null>; password: React.RefObject<HTMLInputElement | null>; confirm: React.RefObject<HTMLButtonElement | null> }) {
  const server = useData((s) => s.servers.find((one) => one.id === ask.serverId))
  // 닫히는 동안에도 이름이 남게
  const kept = useRef(server)
  if (server) kept.current = server
  const { name = '', user = '', host = '', port = sshDefaultPort } = kept.current ?? {}
  const address = `${user}@${host.includes(':') ? `[${host}]` : host}${port === sshDefaultPort ? '' : `:${port}`}`
  // 창이 뜬 채 서버가 지워지면 닫는다
  const removed = !server
  useEffect(() => {
    if (removed && useSudo.getState().asking === ask) ask.done(false)
  }, [removed, ask])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setError(undefined)
    setBusy(false)
  }, [ask])

  const submit = async (): Promise<void> => {
    if (busy) return
    if (!ask.needsPassword) return ask.done(true)
    const input = password.current
    if (!input?.value) return
    if (input.value.length > sudoPasswordMaxChars) return setError(`비밀번호가 너무 길어요. ${sudoPasswordMaxChars}자까지예요`)
    const value = input.value
    input.value = ''
    setBusy(true)
    setError(undefined)
    const result = await api.files.unlock(ask.serverId, value)
    // 기다리는 동안 취소했다
    if (useSudo.getState().asking !== ask) return
    setBusy(false)
    if (result.ok) return ask.done(true)
    setError(result.message)
    input.focus()
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <p className="text-body text-ink-secondary">
        {ask.work ? WORK[ask.work].body : ask.save ? (ask.save.uid === 0 ? 'root 소유 파일이라 일반 권한으로는 저장할 수 없어요.' : '일반 권한으로는 저장할 수 없어요.') : '일반 권한으로는 열 수 없어요.'}
      </p>
      {ask.needsPassword && (
        <PasswordInput
          ref={password}
          label={`${revealed(name)}의 sudo 비밀번호`}
          revealLabel="비밀번호 보기"
          hint={`마지막으로 쓴 뒤 ${Math.round(adminIdleMs / minuteMs)}분, 길어도 ${Math.round(adminMaxMs / (60 * minuteMs))}시간만 기억해요`}
          error={error}
          readOnly={busy}
        />
      )}
      <Target ask={ask} server={`${revealed(name)} · ${revealed(address)}`} />
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button ref={cancel} type="button" onClick={() => ask.done(false)}>
          취소
        </Button>
        <Button ref={confirm} type="submit" variant="primary" disabled={busy}>
          {/* 두 글을 겹쳐 두어 바뀌어도 버튼의 너비가 같다 */}
          <span className="grid justify-items-center">
            <span className={cx('col-start-1 row-start-1', busy && 'invisible')}>{ask.work ? WORK[ask.work].button : ask.save ? '관리자 권한으로 저장' : '관리자 권한으로 열기'}</span>
            <span role="status" className={cx('col-start-1 row-start-1 flex items-center gap-1.5', !busy && 'invisible')}>
              <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
              확인하는 중
            </span>
          </span>
        </Button>
      </div>
    </form>
  )
}

/** 어느 서버의 무엇에 root로 하는 일인지 */
function Target({ ask: { path, save, work }, server }: { ask: SudoAsk; server: string }) {
  const rights = save?.mode ? `권한 ${(save.mode & 0o7777).toString(8).padStart(3, '0')}` : '권한'
  return (
    <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1 rounded-md border border-line bg-bg px-3 py-2.5 text-small">
      <dt className="text-ink-muted">서버</dt>
      <dd className="break-all">{server}</dd>
      <dt className="text-ink-muted">{save ? '파일' : work ? '자리' : '여는 곳'}</dt>
      <dd className="font-mono break-all">{revealed(path)}</dd>
      {save && (
        <>
          <dt className="text-ink-muted">유지</dt>
          <dd>
            {save.uid === 0 ? '소유자 root' : '소유자'} · {rights} 그대로
          </dd>
        </>
      )}
    </dl>
  )
}
