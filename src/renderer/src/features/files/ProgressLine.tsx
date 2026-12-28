// 파일 패널 아래의 "복사하는 중" 한 줄
import { Button } from '../../components/ui/Button'
import { cancelPaste, useWork } from './store'

export function ProgressLine({ serverId }: { serverId: string }) {
  const pasting = useWork((s) => s.pasting[serverId])
  const removing = useWork((s) => s.removing[serverId])
  return (
    <>
      {[
        removing !== undefined && { key: 'remove', verb: '삭제하는 중', name: removing },
        pasting !== undefined && { key: 'paste', verb: '복사하는 중', name: pasting }
      ].map(
        (line) =>
          line && (
            <div key={line.key} role="status" className="flex flex-none items-center gap-2 border-t border-line px-3 py-1.5 text-small">
              <span className="min-w-0 flex-1 truncate text-ink-secondary" title={line.name}>
                {line.verb} · {line.name}
              </span>
              {line.key === 'paste' && (
                <Button size="sm" variant="ghost" onClick={() => cancelPaste(serverId)}>
                  취소
                </Button>
              )}
            </div>
          )
      )}
    </>
  )
}
