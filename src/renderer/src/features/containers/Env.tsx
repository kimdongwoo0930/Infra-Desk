// 상세의 "환경변수". 탭을 열 때만 읽는다. 가린 값은 눈 단추를 누르고 있는 동안만 main에 물어 보여 주고 떼면 지운다.
// 잠긴 줄(늘 가리는 것)은 확인을 통과해야 눈 단추가 된다. 통과했는지는 main이 안다.
// main이 지우면(끊김, 잠금 등) 알려 와서 화면의 값도 바로 없애고, 이름은 둔 채 다음에 읽을 수 있을 때 다시 연다
import { Eye, Lock } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import { containerSecretsMs } from '../../../../shared/config/containers'
import { minuteMs } from '../../../../shared/config/time'
import type { Server } from '../../../../shared/models'
import type { Container, EnvOpened, EnvRow, SecretsOpened } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { IconButton } from '../../components/ui/IconButton'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { compareNames } from '../../lib/fileOrder'
import { useData } from '../../stores/data'
import { dialogOpen } from '../../lib/focus'
import { dialogName, noticeName } from '../../lib/midName'
import { notify } from '../../stores/notices'
import { askContainers } from '../sudo/ask'
import { noticeOf } from './rules'
import { useShown } from './useShown'

const FROM = { image: '이미지', compose: 'compose', run: '실행할 때' }
const MASKED = '••••••••••'
const WHY = '비밀값일 수 있어서 잠갔어요'
const HOW = `${Math.round(containerSecretsMs / minuteMs)}분 동안 눈 단추를 누르고 있으면 보여요`
const COLUMNS = 'grid grid-cols-[170px_minmax(0,1fr)_70px_28px] items-center gap-3 px-5'

export function Env({ server, container, gone: missing, readAt, mac, denied }: { server: Server; container: Container; gone: boolean; /** 목록을 읽은 때 */ readAt: number | undefined; mac: boolean; /** 머리에 [비밀번호 입력]이 있다 */ denied: boolean }) {
  const mask = useData((s) => s.settings?.containers.maskEnv)
  const [got, setGot] = useState<EnvOpened>()
  const [attempt, setAttempt] = useState(0)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const shown = useShown(root)
  /** 확인을 통과한 줄. 정한 시간이 지나거나 main이 지웠으면 없앤다 */
  const [opened, setOpened] = useState<{ rows: EnvRow[]; ms: number }>()
  const [confirming, setConfirming] = useState(false)
  /** main이 지웠다. at은 그때의 readAt: 그 뒤에 목록을 읽었으면 다시 읽을 수 있다 */
  const [lost, setLost] = useState<{ at: number | undefined }>()
  /** 바뀌면 줄을 새로 만들어 누르고 있던 값을 없앤다 */
  const [epoch, setEpoch] = useState(0)
  const seenAt = useRef(readAt)
  seenAt.current = readAt
  /** 확인을 시작한 줄. 통과하면 그 줄의 눈 단추로 포커스 */
  const pressed = useRef<number>(undefined)
  useEffect(() => {
    setOpened(undefined)
    setConfirming(false)
  }, [got])
  useEffect(
    () =>
      api.containers.onEnvCleared((cleared) => {
        if (cleared.serverId !== server.id || cleared.containerId !== container.id) return
        setOpened(undefined)
        setEpoch((n) => n + 1)
        if (!cleared.all) return
        setConfirming(false)
        setLost({ at: seenAt.current })
      }),
    [server.id, container.id]
  )
  useEffect(() => {
    const at = pressed.current
    if (!opened || at === undefined) return
    // 확인 창이 닫히며 포커스를 돌려줄 곳을 찾은 뒤에. 자물쇠는 눈 단추로 바뀌어 없다
    const timer = setTimeout(() => {
      pressed.current = undefined
      if ((!document.activeElement || document.activeElement === document.body) && !dialogOpen()) root?.querySelector<HTMLElement>(`[data-env-at="${at}"] button`)?.focus()
    }, 100)
    return () => clearTimeout(timer)
  }, [opened])
  useEffect(() => {
    if (!opened) return
    const timer = setTimeout(() => setOpened(undefined), opened.ms)
    return () => clearTimeout(timer)
  }, [opened])
  const name = noticeName(container.name)
  const title = `${dialogName(container.name)}의 비밀값을 볼까요?`

  /** 확인 창에서 눌렀거나 비밀번호 창이 보냈다 */
  const unlock = async (password?: string): Promise<SecretsOpened> => {
    const next = await api.containers.unlockSecrets(server.id, container.id, password)
    if (next.state === 'ok') setOpened(next)
    else if (next.state === 'confirm') setConfirming(true)
    return next
  }
  const cannot = (body: string): void => notify({ tag: `secrets:${server.id}`, tone: 'warning', title: `${name}의 비밀값을 열지 못했어요`, body })
  const ask = async (at: number): Promise<void> => {
    pressed.current = at
    const kind = await api.containers.askSecrets(server.id, container.id)
    if (kind === 'confirm') return setConfirming(true)
    if (kind !== 'password') return cannot(kind === 'lost' ? '연결이 끊겼어요' : '확인하지 못했어요. 다시 해 주세요')
    await askContainers(
      server.id,
      { title, button: '비밀값 보기', body: '본인인지 확인해요.', hint: `${HOW}. 비밀번호는 기억하지 않아요` },
      async (password) => {
        const next = await unlock(password)
        return next.state === 'failed' ? { ok: false, code: 'failed', message: next.message } : { ok: true, value: true }
      },
      () => api.containers.cancelSecrets()
    )
  }
  // 가린 화면으로 돌아오면 main이 지웠을 수 있어 다시 읽는다
  useEffect(() => {
    if (!shown || missing) return
    let gone = false
    void api.containers.openEnv(server.id, container.id).then((next) => {
      if (gone) return
      setGot(next)
      if (next.state === 'failed' && next.why === 'lost') setLost({ at: seenAt.current })
    })
    return () => {
      gone = true
      setGot(undefined)
      setLost(undefined)
      void api.containers.closeEnv()
    }
  // 다시 시작할 때마다 읽지 않는다. 되풀이해 죽는 컨테이너면 그때마다 sudo를 띄운다
  }, [server.id, container.id, missing, shown, mask, attempt])
  // 지워진 뒤에 목록을 읽었으면 다시 연다. 이전의 줄은 그동안 그대로 둔다
  useEffect(() => {
    if (!lost || lost.at === readAt || readAt === undefined || !shown || missing) return
    let gone = false
    void api.containers.openEnv(server.id, container.id).then((next) => {
      if (gone) return
      if (next.state === 'failed' && next.why === 'lost') return setLost({ at: readAt })
      setLost(undefined)
      setGot(next)
    })
    return () => {
      gone = true
    }
  }, [lost, readAt, shown, missing])

  let body
  if (missing) {
    body = <p className="p-8 text-center text-body text-ink-muted">지금은 읽을 수 없어요</p>
  } else if (!got) {
    body = (
      <div role="status" aria-label="환경변수를 읽는 중" className="flex flex-col gap-4 px-5 py-4">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-3 w-full" />
        ))}
      </div>
    )
  } else if (got.state !== 'ok') {
    const notice = got.state === 'gone' ? { title: '지금은 없는 컨테이너예요' } : noticeOf(got, server, mac)
    body = (
      <div role="status" className="flex flex-col items-center gap-2 p-8 text-center">
        <p className="text-body font-semibold break-keep">{notice.title === '컨테이너를 읽지 못했어요' ? '환경변수를 읽지 못했어요' : notice.title}</p>
        {'detail' in notice && notice.detail && <p className="text-small break-keep text-ink-muted">{notice.detail}</p>}
        {'action' in notice && notice.action && !(denied && notice.action === 'password') && (
          <Button size="sm" onClick={() => void (notice.action === 'password' ? askContainers(server.id) : Promise.resolve()).then(() => setAttempt((n) => n + 1))}>
            {notice.action === 'password' ? '비밀번호 입력' : '다시 확인'}
          </Button>
        )}
      </div>
    )
  } else if (got.rows.length === 0) {
    body = <p className="p-8 text-center text-body font-semibold">환경변수가 없어요</p>
  } else {
    body = (
      <div role="table" aria-label="환경변수" className="pb-6 text-body">
        <div role="row" className={`${COLUMNS} sticky top-0 border-b border-line bg-surface py-1.5 text-small text-ink-muted`}>
          <span role="columnheader">이름</span>
          <span role="columnheader">값</span>
          <span role="columnheader">나온 곳</span>
          <span />
        </div>
        {(opened?.rows ?? got.rows)
          // 지워진 것은 가리지 않고 보이던 값도 없앤다
          .map(({ value, ...row }) => (lost || value === undefined ? row : { ...row, value }))
          .sort((a, b) => compareNames(a.name, b.name))
          .map((row) => (
            // 다시 잠기면 새로 만들어 누르고 있던 값도 사라진다
            <Variable key={`${epoch} ${row.at} ${row.revealable}`} row={row} server={server} container={container} shown={shown} onLock={() => void ask(row.at)} onGone={() => setOpened(undefined)} />
          ))}
        {got.capped && <p className="px-5 py-2 text-small text-ink-muted">500개까지만 보여요</p>}
      </div>
    )
  }
  return (
    <div ref={setRoot} className="relative min-h-0 flex-1 overflow-auto pb-[var(--notice-space,0px)]">
      {body}
      {confirming && (
        <ConfirmDialog
          open
          onCancel={() => setConfirming(false)}
          title={title}
          description={`${HOW}. 옆에서 화면을 보는 사람이 없는지 확인해 주세요`}
          cancelLabel="취소"
          confirmLabel="비밀값 보기"
          onConfirm={() => {
            setConfirming(false)
            void unlock().then((next) => next.state === 'failed' && cannot(next.message))
          }}
        />
      )}
    </div>
  )
}

interface VariableProps {
  row: EnvRow
  server: Server
  container: Container
  shown: boolean
  /** 잠긴 줄의 자물쇠 */
  onLock: () => void
  /** 통과한 줄의 값을 main이 지웠다 */
  onGone: () => void
}

function Variable({ row, server, container, shown, onLock, onGone }: VariableProps) {
  const [value, setValue] = useState<string>()
  const held = useRef(false)
  const show = (): void => {
    if (held.current) return
    held.current = true
    void api.containers.revealEnv(server.id, container.id, row.at).then((next) => {
      if (next === undefined && row.locked) onGone()
      else if (held.current) setValue(next)
    })
  }
  const hide = (): void => {
    held.current = false
    setValue(undefined)
  }
  // 누른 채 창을 떠나면 떼는 것을 못 듣는다
  useEffect(() => {
    window.addEventListener('blur', hide)
    return () => window.removeEventListener('blur', hide)
  }, [])
  useEffect(() => {
    if (!shown) hide()
  }, [shown])
  const press = (event: KeyboardEvent): void => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    show()
  }
  const text = row.value ?? value
  return (
    <div role="row" data-env-at={row.at} className={`${COLUMNS} min-h-9 border-b border-line py-1`}>
      <span role="cell" title={revealed(row.name)} className="truncate font-mono text-small">
        {revealed(row.name)}
      </span>
      <span role="cell" className="min-w-0 font-mono text-small">
        {text !== undefined ? (
          <span className="break-all whitespace-pre-wrap select-text">
            {revealed(text)}
            {row.cut && <span className="text-ink-muted"> …(잘림)</span>}
          </span>
        ) : row.revealable ? (
          <span className="text-ink-muted" aria-label="가린 값">
            {MASKED}
          </span>
        ) : (
          <Tip text={WHY}>
            <span tabIndex={0} aria-label="가린 값" className="cursor-help text-ink-muted">
              {MASKED}
            </span>
          </Tip>
        )}
      </span>
      <span role="cell" className="truncate text-small text-ink-muted">
        {FROM[row.source]}
      </span>
      <span role="cell">
        {row.locked && !row.revealable && <IconButton label="비밀값 보기" size="sm" icon={<Lock />} onClick={onLock} />}
        {row.revealable && (
          <IconButton
            label="누르고 있으면 보기"
            size="sm"
            icon={<Eye />}
            onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
              if (event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              show()
            }}
            onPointerUp={hide}
            onPointerCancel={hide}
            onLostPointerCapture={hide}
            onKeyDown={press}
            onKeyUp={hide}
            onBlur={hide}
          />
        )}
      </span>
    </div>
  )
}
