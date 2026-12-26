// 터미널 탭 하나: 위 줄(어느 서버의 무엇인지)과 터미널
import { useState } from 'react'
import type { Server } from '../../../../shared/models'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'
import type { TerminalSupport } from '../../api/terminal'
import { StatusDot } from '../../components/ui/StatusDot'
import { statusOf } from '../../lib/status'
import { statusText } from '../../lib/statusText'
import { useData } from '../../stores/data'
import { TerminalView } from './TerminalView'

export function TerminalTab({ server, support, active }: { server: Server; support: TerminalSupport; active: boolean }) {
  const [channel] = useState(() => support.open())
  const status = useData((s) => statusOf(s.statuses, server.id))
  const fontSizePx = useData((s) => s.settings?.terminal.fontSizePx ?? DEFAULT_SETTINGS.terminal.fontSizePx)
  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex h-[34px] flex-none items-center gap-2.5 border-b border-line pr-3 pl-4">
        <StatusDot status={status} label={statusText[status]} />
        <span className="truncate font-mono text-small">{`${server.user}@${server.name}`}</span>
        {support.badge && (
          <span className="flex-none rounded-full bg-surface-hover px-2 text-label text-ink-secondary">{support.badge}</span>
        )}
      </div>
      <TerminalView channel={channel} active={active} fontSizePx={fontSizePx} />
      {support.Debug && <support.Debug channel={channel} />}
    </div>
  )
}
