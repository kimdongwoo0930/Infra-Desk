// 7단계에서 채운다
import type { Server } from '../../../../shared/models'
import { Badge } from '../../components/ui/Badge'
import { StatusDot } from '../../components/ui/StatusDot'
import { statusOf, statusText } from '../../lib/status'
import { useData } from '../../stores/data'

export function Overview({ server }: { server: Server }) {
  const status = useData((s) => statusOf(s.statuses, server.id))
  const tone = status === 'connected' ? 'success' : status === 'auth-failed' ? 'warning' : undefined

  return (
    <div className="flex items-center gap-3 p-7">
      <h1 title={server.name} className="min-w-0 truncate text-title">
        {server.name}
      </h1>
      <Badge tone={tone} icon={tone ? undefined : <StatusDot status={status} label={statusText[status]} decorative />}>
        {statusText[status]}
      </Badge>
    </div>
  )
}
