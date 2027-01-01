// 관리자 권한으로 열기·저장의 창 (design/screens/FileSudo). 비밀번호는 칸에만 있고, 보내자마자 비운다
import { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { adminIdleMs, adminMaxMs, sudoPasswordMaxChars } from '../../../../shared/config/limits'
import { computerName } from '../../../../shared/config/os'
import { minuteMs } from '../../../../shared/config/time'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { serverLabel } from '../../lib/serverAddress'
import { useData } from '../../stores/data'
import { useSudo, type AdminVerb, type SudoAsk } from './ask'

const WORK: Record<AdminVerb, { title: string; button: string; body: string }> = {
  create: { title: '관리자 권한으로 만들까요?', button: '관리자 권한으로 만들기', body: '일반 권한으로는 만들 수 없어요.' },
  rename: { title: '관리자 권한으로 이름을 바꿀까요?', button: '관리자 권한으로 바꾸기', body: '일반 권한으로는 바꿀 수 없어요.' },
  paste: { title: '관리자 권한으로 붙여넣을까요?', button: '관리자 권한으로 붙여넣기', body: '일반 권한으로는 붙여넣을 수 없어요.' },
  // 지울 것은 다음 창에서 보고 확인한다
  delete: { title: '관리자 권한이 필요해요', button: '관리자 권한으로 보기', body: '일반 권한으로는 삭제할 수 없어요. 지울 것을 관리자 권한으로 먼저 살펴봐요.' },
  upload: { title: '관리자 권한으로 업로드할까요?', button: '관리자 권한으로 업로드', body: '일반 권한으로는 이 폴더에 쓸 수 없어요. 새로 올린 것은 root 소유가 돼요.' },
  download: { title: '관리자 권한으로 다운로드할까요?', button: '관리자 권한으로 다운로드', body: '' },
  ports: { title: '관리자 권한으로 이름을 볼까요?', button: '관리자 권한으로 보기', body: '다른 계정이 연 포트의 프로그램 이름은 일반 권한으로 볼 수 없어요.' },
  containers: { title: '관리자 권한으로 컨테이너를 볼까요?', button: '관리자 권한으로 보기', body: '일반 권한으로는 Docker를 읽을 수 없어요.' }
}

const titleOf = (ask: SudoAsk | null): string => {
  if (ask?.transfer?.denied) return '읽을 수 없는 것이 있어요'
  if (ask?.words) return ask.words.title
  if (ask?.work) return WORK[ask.work].title
  return ask?.save ? '관리자 권한으로 저장할까요?' : '관리자 권한으로 열까요?'
}

function bodyOf({ work, save, transfer, words }: SudoAsk): string {
  if (words) return words.body ?? '일반 권한으로는 Docker를 쓸 수 없어요.'
  if (transfer?.denied) return `고른 것 가운데 ${transfer.denied.toLocaleString('ko-KR')}개는 일반 권한으로 읽을 수 없어요. 관리자 권한으로 받은 것은 이 ${computerName(window.api.os)}에서 나만 읽을 수 있어요.`
  if (transfer?.retry && work === 'upload') return '일반 권한으로는 쓸 수 없는 곳이 있어요. 새로 올린 것은 root 소유가 돼요.'
  if (work === 'download') return `일반 권한으로는 읽을 수 없어요. 받은 것은 이 ${computerName(window.api.os)}에서 나만 읽을 수 있어요.`
  if (work) return WORK[work].body
  if (save) return save.uid === 0 ? 'root 소유 파일이라 일반 권한으로는 저장할 수 없어요.' : '일반 권한으로는 저장할 수 없어요.'
  return '일반 권한으로는 열 수 없어요.'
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
      title={titleOf(shown)}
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
  const name = kept.current?.name ?? ''
  // 창이 뜬 채 서버가 지워지면 닫는다
  const removed = !server
  useEffect(() => {
    if (removed && useSudo.getState().asking === ask) ask.done(false)
  }, [removed, ask])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  /** 비밀번호 칸에 적은 것이 있다. 값은 여기 두지 않는다 */
  const [typed, setTyped] = useState(false)
  useEffect(() => {
    setError(undefined)
    setBusy(false)
    setTyped(false)
  }, [ask])
  // [빼고 다운로드]가 있는 창은 비밀번호를 적어야 주 단추가 눌린다
  const empty = Boolean(ask.without) && ask.needsPassword && !typed

  const submit = async (): Promise<void> => {
    if (busy) return
    if (!ask.needsPassword) return ask.done(true)
    const input = password.current
    if (!input?.value) return
    if (input.value.length > sudoPasswordMaxChars) return setError(`비밀번호가 너무 길어요. ${sudoPasswordMaxChars}자까지예요`)
    const value = input.value
    input.value = ''
    setTyped(false)
    setBusy(true)
    setError(undefined)
    const result = await (ask.unlock ?? ((password: string) => api.files.unlock(ask.serverId, password)))(value)
    // 기다리는 동안 취소했다
    if (useSudo.getState().asking !== ask) return
    setBusy(false)
    if (result.ok) return ask.done(true)
    setError(result.code === 'locked' && ask.save ? '화면이 잠겨서 저장하지 않았어요. 비밀번호를 다시 넣어 주세요' : result.message)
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
      <p className="text-body text-ink-secondary">{bodyOf(ask)}</p>
      {ask.needsPassword && (
        <PasswordInput
          ref={password}
          label={`${revealed(name)}의 sudo 비밀번호`}
          revealLabel="비밀번호 보기"
          hint={ask.words?.hint ?? `마지막으로 쓴 뒤 ${Math.round(adminIdleMs / minuteMs)}분, 길어도 ${Math.round(adminMaxMs / (60 * minuteMs))}시간만 기억해요`}
          error={error}
          readOnly={busy}
          onChange={(event) => setTyped(event.currentTarget.value !== '')}
        />
      )}
      <Target ask={ask} server={serverLabel(kept.current)} />
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        <Button ref={cancel} type="button" onClick={() => ask.done(false)}>
          취소
        </Button>
        {ask.without && (
          <Button type="button" onClick={ask.without}>
            빼고 다운로드
          </Button>
        )}
        <Button ref={confirm} type="submit" variant="primary" disabled={busy || empty}>
          {/* 두 글을 겹쳐 두어 바뀌어도 버튼의 너비가 같다 */}
          <span className="grid justify-items-center">
            <span className={cx('col-start-1 row-start-1', busy && 'invisible')}>{ask.words ? ask.words.button : ask.work ? WORK[ask.work].button : ask.save ? '관리자 권한으로 저장' : '관리자 권한으로 열기'}</span>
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
function Target({ ask: { path, save, work, transfer }, server }: { ask: SudoAsk; server: string }) {
  const rights = save?.mode ? `권한 ${(save.mode & 0o7777).toString(8).padStart(3, '0')}` : '권한'
  return (
    <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1 rounded-md border border-line bg-bg px-3 py-2.5 text-small">
      <dt className="text-ink-muted">서버</dt>
      <dd className="break-all">{server}</dd>
      {/* 포트의 이름 보기와 컨테이너는 경로가 없다 */}
      {work !== 'ports' && work !== 'containers' && (
        <>
          <dt className="text-ink-muted">{save ? '파일' : work === 'upload' ? '올릴 곳' : work === 'download' ? '받을 것' : work ? '자리' : '여는 곳'}</dt>
          <dd className="font-mono break-all">
            {revealed(path)}
            {work === 'download' && transfer && transfer.items.length > 1 && <span className="font-sans"> 외 {(transfer.items.length - 1).toLocaleString('ko-KR')}개</span>}
          </dd>
        </>
      )}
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
