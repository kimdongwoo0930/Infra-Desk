// 여러 대를 확인한 결과. ssh config와 Tailscale이 같이 쓴다
import { Check, ExternalLink, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { Table } from '../../components/ui/Table'
import { closeAddServer } from '../../stores/ui'
import { SecretForm } from '../check/CheckSteps'
import {
  cancelBatch,
  isAsking,
  isDone,
  retryItem,
  saveAnyway,
  STEP_MARKS,
  trustItem,
  useAdd,
  type BatchItem,
  type ImportMethod
} from './store'

export function BatchResult({ method }: { method: ImportMethod }) {
  const batch = useAdd((s) => s[method].batch)
  const [trusting, setTrusting] = useState<string | null>(null)
  // 틀려서 다시 물으면 같은 창이 다시 열린다
  const [answering, setAnswering] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => heading.current?.focus(), [])

  if (!batch) return null
  const { items } = batch
  const saved = items.filter((i) => i.state === 'saved').length
  const failed = items.filter((i) => i.state === 'failed').length
  const asking = items.filter(isAsking)
  const done = items.filter(isDone).length
  const summary = [saved && `${saved}대 저장`, failed && `${failed}대 실패`, asking.length && `${asking.length}대 확인 필요`]
    .filter(Boolean)
    .join(' · ')
  const progress =
    done === items.length
      ? `${items.length}대 모두 끝났어요`
      : `${items.length}대 중 ${done}대 끝${asking.length ? ` · ${asking.map((i) => i.name).join(', ')} 서버는 ${asking.every((i) => i.state === 'needs-trust') ? '지문을 확인하면' : '필요한 것을 해 주면'} 이어서 진행해요` : ''}`
  const target = items.find((i) => i.name === trusting && i.state === 'needs-trust')
  const secretFor = items.find((i) => i.name === answering && i.state === 'needs-secret')

  /** 누른 버튼이 사라지므로 포커스는 제목으로 */
  const act = (run: () => void): void => {
    run()
    heading.current?.focus()
  }

  return (
    <>
      <section aria-label="확인 결과" className="overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex flex-wrap items-center gap-2 px-4.5 pt-4 pb-2.5">
          <h2 ref={heading} tabIndex={-1} className="text-heading outline-none">
            확인 결과
          </h2>
          {summary && <Badge tone={failed ? 'warning' : asking.length ? 'accent' : 'success'}>{summary}</Badge>}
        </header>
        <div
          role="progressbar"
          aria-label="확인 진행"
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={done}
          className="mx-4.5 h-1 overflow-hidden rounded-full bg-surface-hover"
        >
          <div className="h-full bg-accent motion-safe:transition-[width]" style={{ width: `${(done / items.length) * 100}%` }} />
        </div>
        <p aria-live="polite" className="px-4.5 pt-2 pb-2.5 text-small text-ink-muted">
          {progress}
        </p>
        <div className="border-t border-line">
          <Table
            plain
            label="확인 결과"
            columns={[{ header: '이름', className: 'w-36' }, { header: '연결', className: 'w-52' }, { header: '결과' }]}
            rows={items.map((item) => ({
              id: item.name,
              cells: [
                <span title={item.name} className="block max-w-32 truncate font-semibold">
                  {item.name}
                </span>,
                <code title={`${item.draft.user}@${item.draft.host}`} className="block max-w-46 truncate text-code text-ink-secondary">
                  {item.draft.user}@{item.draft.host}
                </code>,
                <Outcome
                  item={item}
                  onTrust={() => setTrusting(item.name)}
                  onAnswer={() => setAnswering(item.name)}
                  onRetry={() => act(() => retryItem(method, item.name))}
                  onSave={() => act(() => saveAnyway(method, item.name))}
                />
              ]
            }))}
          />
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-small text-ink-muted">
          {failed ? '실패한 서버는 저장하지 않았어요. ' : ''}
          {asking.length ? '기다리는 서버는 확인을 마쳐야 저장해요. ' : ''}탭을 닫아도 저장한 서버는 그대로 있어요
        </p>
        <Button
          onClick={() => {
            cancelBatch(method)
            // 누른 버튼이 사라지므로 추가 방법으로
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>('[aria-label="추가 방법"] [aria-checked=true]')?.focus()
            )
          }}
        >
          선택으로 돌아가기
        </Button>
        <Button onClick={closeAddServer}>닫기</Button>
      </div>

      {secretFor?.secret && secretFor.checkId && (
        <DialogFrame
          open
          onClose={() => setAnswering(null)}
          title={`${secretFor.name}, ${secretFor.secret === 'password' ? '비밀번호' : '키 암호'}가 필요해요`}
          className="w-110"
        >
          <SecretForm
            key={`${secretFor.checkId} ${secretFor.secret}`}
            checkId={secretFor.checkId}
            secret={secretFor.secret}
            message={secretFor.message}
            retry={secretFor.retry}
            onCancel={() => setAnswering(null)}
            className="flex flex-col gap-2.5"
          />
        </DialogFrame>
      )}

      {target && (
        <DialogFrame
          open
          onClose={() => setTrusting(null)}
          title={`${target.name}, 처음 보는 호스트 키예요`}
          className="w-130"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            cancel.current?.focus()
          }}
        >
          <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1">
            <dt className="text-small text-ink-muted">주소</dt>
            <dd className="min-w-0 text-code break-all">{target.draft.host}</dd>
            <dt className="text-small text-ink-muted">종류</dt>
            <dd className="text-code">{target.hostKey?.type}</dd>
            <dt className="text-small text-ink-muted">지문</dt>
            <dd className="min-w-0 text-code break-all select-text">{target.hostKey?.fingerprint}</dd>
          </dl>
          <div className="mt-1 flex justify-end gap-2">
            <Button ref={cancel} onClick={() => setTrusting(null)}>
              취소
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                trustItem(method, target.name)
                setTrusting(null)
                requestAnimationFrame(() => heading.current?.focus())
              }}
            >
              신뢰하고 계속
            </Button>
          </div>
        </DialogFrame>
      )}
    </>
  )
}

function Outcome({
  item,
  onTrust,
  onAnswer,
  onRetry,
  onSave
}: {
  item: BatchItem
  onTrust: () => void
  onAnswer: () => void
  onRetry: () => void
  onSave: () => void
}) {
  if (item.state === 'waiting' || item.state === 'trusted') return <span className="text-ink-muted">기다리는 중</span>
  if (item.state === 'running') {
    return (
      <span className="flex items-center gap-2">
        <LoaderCircle className="size-3.5 flex-none text-accent-ink motion-safe:animate-spin" />
        확인 중{item.step > 0 ? `(${STEP_MARKS[item.step - 1]})` : ''}
      </span>
    )
  }
  if (item.state === 'saved') {
    return (
      <span className="flex items-center gap-2">
        <Check className="size-3.5 flex-none text-success" />
        {item.title}
      </span>
    )
  }
  if (item.state === 'needs-secret') {
    const what = item.secret === 'password' ? '비밀번호가' : '키 암호가'
    return (
      <Waiting title={`${STEP_MARKS[item.step - 1]} ${what} ${item.retry ? '맞지 않아요' : '필요해요'}`}>
        <Button size="sm" onClick={onAnswer}>
          입력
        </Button>
      </Waiting>
    )
  }
  if (item.state === 'needs-login') {
    return (
      <Waiting title={`${STEP_MARKS[item.step - 1]} 브라우저 로그인이 필요해요`} detail="기기를 추가하라는 화면이 나오면 승인하지 마세요">
        <Button size="sm" icon={<ExternalLink />} onClick={() => void api.check.openLogin(item.checkId!)}>
          브라우저에서 로그인
        </Button>
      </Waiting>
    )
  }
  const trust = item.state === 'needs-trust'
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-40 items-start gap-2">
        {trust ? (
          <TriangleAlert className="mt-0.5 size-3.5 flex-none text-warning" />
        ) : (
          <X className="mt-0.5 size-3.5 flex-none text-danger" />
        )}
        <p className="min-w-0 break-words">
          <span className={cx('block', !trust && 'text-danger')}>
            {trust ? `${STEP_MARKS[item.step - 1]} 처음 보는 호스트 키` : item.title}
          </span>
          {item.detail && <span className="block text-small text-ink-muted">{item.detail}</span>}
        </p>
      </div>
      {trust ? (
        <Button size="sm" onClick={onTrust}>
          지문 보고 신뢰
        </Button>
      ) : (
        <div className="ml-auto flex flex-none gap-2">
          {item.savable && (
            <Button size="sm" variant="ghost" onClick={onSave}>
              그래도 저장
            </Button>
          )}
          <Button size="sm" onClick={onRetry}>
            {item.wrongPassword ? '다시 입력' : '다시 확인'}
          </Button>
        </div>
      )}
    </div>
  )
}

/** 내가 해 줘야 이어 가는 줄 */
function Waiting({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-40 items-start gap-2">
        <TriangleAlert className="mt-0.5 size-3.5 flex-none text-warning" />
        <p className="min-w-0 break-words">
          <span className="block">{title}</span>
          {detail && <span className="block text-small text-warning">{detail}</span>}
        </p>
      </div>
      {children}
    </div>
  )
}
