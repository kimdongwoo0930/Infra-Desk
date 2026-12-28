// 삭제 확인. 서버에는 휴지통이 없어서 어느 서버의 무엇인지와 세어 본 것을 보여주고 [영구 삭제]를 눌러야 지운다
import { useEffect, useRef } from 'react'
import { removeCountMax } from '../../../../shared/config/limits'
import type { RemoveCount } from '../../../../shared/models'
import { revealed } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { DialogFrame } from '../../components/ui/DialogFrame'
import { Skeleton } from '../../components/ui/Skeleton'
import { serverLabel } from '../../lib/serverAddress'
import { useData } from '../../stores/data'
import { docKey, useDocs } from '../editor/store'
import { sizeText } from '../editor/describe'
import { inside } from './entries'
import { cancelRemove, confirmRemove, useWork } from './store'

const countText = ({ files, bytes, over, unknown }: Omit<RemoveCount, 'each'>): string => {
  if (unknown) return '다 세지 못했어요'
  if (over) return `파일 ${removeCountMax.toLocaleString('ko-KR')}개 넘음`
  return `파일 ${files.toLocaleString('ko-KR')}개 · ${sizeText(bytes)}`
}

export function DeleteDialog() {
  const deleting = useWork((s) => s.deleting)
  /** 지울 것 안에서 저장 안 한 파일의 수 */
  const unsaved = useDocs((s) => {
    if (!deleting) return 0
    const prefix = docKey(deleting.serverId, '')
    return Object.entries(s.docs).filter(([key, doc]) => doc.dirty && key.startsWith(prefix) && deleting.items.some((item) => inside(key.slice(prefix.length), item.path))).length
  })
  const server = useData((s) => s.servers.find((one) => one.id === deleting?.serverId))
  const cancel = useRef<HTMLButtonElement>(null)
  // 창이 뜬 채 서버가 목록에서 지워지면 닫는다
  const removed = deleting !== null && !server
  useEffect(() => {
    if (removed) cancelRemove()
  }, [removed])
  if (!deleting) return null
  const { items, count } = deleting

  const [only] = items
  const title =
    items.length > 1 ? `${items.length}개 항목을 영구 삭제할까요?` : only!.kind === 'dir' ? '이 폴더를 영구 삭제할까요?' : only!.kind === 'link' ? '이 링크를 영구 삭제할까요?' : '이 파일을 영구 삭제할까요?'

  return (
    <DialogFrame
      open
      onClose={cancelRemove}
      title={title}
      role="alertdialog"
      className="w-110"
      // 실수로 Enter를 눌러도 안전하게 취소에 포커스
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        cancel.current?.focus()
      }}
    >
      <p className="text-body text-ink-secondary">서버에는 휴지통이 없어서 되돌릴 수 없어요.</p>
      {deleting.admin && <p className="text-body text-warning">관리자 권한으로 지워요</p>}
      <dl className="grid grid-cols-[64px_1fr] gap-x-3 rounded-md border border-line bg-bg px-3 py-2 text-small">
        <dt className="text-ink-muted">서버</dt>
        <dd className="break-all">{serverLabel(server)}</dd>
      </dl>
      <ul role="status" className="max-h-40 flex-none overflow-y-auto rounded-md border border-line bg-bg px-3 py-2 text-small leading-[22px]">
        {items.map((item, index) => (
          <li key={item.path} className="flex items-start gap-3">
            <span className="min-w-0 flex-1 font-mono break-all">
              {revealed(item.path)}
              {item.kind === 'dir' && '/'}
              {item.kind === 'link' && <span className="font-sans text-ink-muted"> (링크만)</span>}
            </span>
            {item.kind === 'dir' && (
              <span className="flex h-[22px] flex-none items-center text-ink-muted">
                {count ? countText(count.each?.[index] ?? count) : <Skeleton className="h-2.5 w-24" />}
              </span>
            )}
          </li>
        ))}
      </ul>
      {items.length > 1 && count && (
        <p className="text-small text-ink-secondary">
          {!count.unknown && '모두 '}
          {countText(count)}
        </p>
      )}
      {unsaved > 0 && <p className="text-small text-warning">저장 안 한 고친 내용이 있는 파일이 {unsaved}개 들어 있어요</p>}
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button ref={cancel} onClick={cancelRemove}>
          취소
        </Button>
        <Button variant="danger" disabled={!count} onClick={() => void confirmRemove()}>
          영구 삭제
        </Button>
      </div>
    </DialogFrame>
  )
}
