// 예시 모드의 터미널 아래 칸. 최근에 보낸 글자를 조각별로
import { useEffect, useState } from 'react'
import type { TerminalChannel } from '../../../../shared/models'
import type { MockShell } from './shell'

export function SentLog({ channel }: { channel: TerminalChannel }) {
  const [pieces, setPieces] = useState<string[]>([])
  useEffect(() => {
    const stop = (channel as MockShell).onSent(setPieces)
    return () => void stop()
  }, [channel])
  return (
    <div className="flex h-control-md flex-none items-center gap-2 border-t border-line px-4">
      <span className="flex-none text-label text-ink-muted">보낸 글자</span>
      {/* 넘치면 오른쪽(최근)이 보이게 */}
      <div className="flex min-w-0 flex-1 justify-end overflow-hidden font-mono text-small whitespace-pre text-ink-secondary">
        {pieces.map((piece) => JSON.stringify(piece).replaceAll('\x7f', '\\x7f')).join(' ')}
      </div>
    </div>
  )
}
