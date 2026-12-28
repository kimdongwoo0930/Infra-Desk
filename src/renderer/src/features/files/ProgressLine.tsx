// 파일 패널 아래의 "복사하는 중" 한 줄
import { Button } from '../../components/ui/Button'
import { cancelLook, cancelPaste, useWork } from './store'

export function ProgressLine({ serverId }: { serverId: string }) {
  const pasting = useWork((s) => s.pasting[serverId])
  const removing = useWork((s) => s.removing[serverId])
  const looking = useWork((s) => s.looking[serverId])
  return (
    <>
      {[
        looking && { key: 'look', verb: '삭제할 것을 살펴보는 중', name: undefined, cancel: cancelLook },
        removing !== undefined && { key: 'remove', verb: '삭제하는 중', name: removing, cancel: undefined },
        pasting !== undefined && { key: 'paste', verb: '복사하는 중', name: pasting, cancel: cancelPaste }
      ].map(
        (line) =>
          line && (
            <div key={line.key} role="status" className="flex flex-none items-center gap-2 border-t border-line px-3 py-1.5 text-small">
              <span className="min-w-0 flex-1 truncate text-ink-secondary" title={line.name}>
                {line.verb}
                {line.name !== undefined && ` · ${line.name}`}
              </span>
              {line.cancel && (
                <Button size="sm" variant="ghost" onClick={() => line.cancel?.(serverId)}>
                  취소
                </Button>
              )}
            </div>
          )
      )}
    </>
  )
}
