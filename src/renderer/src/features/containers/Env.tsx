// 상세의 "환경변수". 탭을 열 때만 읽는다. 가린 값은 눈 단추를 누르고 있는 동안만 main에 물어 보여 주고 떼면 지운다
import { Eye } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import type { Server } from '../../../../shared/models'
import type { Container, EnvOpened, EnvRow } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { IconButton } from '../../components/ui/IconButton'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { compareNames } from '../../lib/fileOrder'
import { useData } from '../../stores/data'
import { askContainers } from '../sudo/ask'
import { noticeOf } from './rules'
import { useShown } from './useShown'

const FROM = { image: '이미지', compose: 'compose', run: '실행할 때' }
const MASKED = '••••••••••'
const WHY = '비밀값일 수 있어서 가려요. 터미널에서 볼 수 있어요'
const COLUMNS = 'grid grid-cols-[170px_minmax(0,1fr)_70px_28px] items-center gap-3 px-5'

export function Env({ server, container, connected, gone: missing, mac, denied }: { server: Server; container: Container; connected: boolean; gone: boolean; mac: boolean; /** 머리에 [비밀번호 입력]이 있다 */ denied: boolean }) {
  const mask = useData((s) => s.settings?.containers.maskEnv)
  const [got, setGot] = useState<EnvOpened>()
  const [attempt, setAttempt] = useState(0)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const shown = useShown(root)
  // 가린 화면으로 돌아오면 main이 지웠을 수 있어 다시 읽는다
  useEffect(() => {
    if (!shown || !connected || missing) return
    let gone = false
    void api.containers.openEnv(server.id, container.id).then((next) => !gone && setGot(next))
    return () => {
      gone = true
      setGot(undefined)
      void api.containers.closeEnv()
    }
  // 다시 시작할 때마다 읽지 않는다. 되풀이해 죽는 컨테이너면 그때마다 sudo를 띄운다
  }, [server.id, container.id, connected, missing, shown, mask, attempt])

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
        {[...got.rows]
          .sort((a, b) => compareNames(a.name, b.name))
          .map((row) => (
            <Variable key={row.at} row={row} server={server} container={container} shown={shown} />
          ))}
        {got.capped && <p className="px-5 py-2 text-small text-ink-muted">500개까지만 보여요</p>}
      </div>
    )
  }
  return (
    <div ref={setRoot} className="relative min-h-0 flex-1 overflow-auto pb-[var(--notice-space,0px)]">
      {body}
    </div>
  )
}

function Variable({ row, server, container, shown }: { row: EnvRow; server: Server; container: Container; shown: boolean }) {
  const [value, setValue] = useState<string>()
  const held = useRef(false)
  const show = (): void => {
    if (held.current) return
    held.current = true
    void api.containers.revealEnv(server.id, container.id, row.at).then((next) => held.current && setValue(next))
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
    <div role="row" className={`${COLUMNS} min-h-9 border-b border-line py-1`}>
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
