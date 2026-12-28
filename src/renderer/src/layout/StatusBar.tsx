import { features } from '../api'
import { active } from '../features/transfer/format'
import { useTransfers } from '../features/transfer/store'
import { useOnline } from '../lib/online'
import { countStatuses, shownKind, statusOf } from '../lib/status'
import { useData } from '../stores/data'
import { useUi } from '../stores/ui'

export function StatusBar() {
  const loaded = useData((s) => s.loaded)
  const servers = useData((s) => s.servers)
  const statuses = useData((s) => s.statuses)
  const seconds = useData((s) => s.settings?.servers.keepaliveSec)
  const version = useData((s) => s.app?.version)
  const tabs = useUi((s) => s.tabs)
  const transfers = useTransfers((s) => s.rows.filter(active).length)
  const inSettings = useUi((s) => s.view.kind === 'settings')

  const online = useOnline()
  const counts = countStatuses(servers, statuses, online)
  const connected = counts.find((c) => c.kind === 'connected')?.count ?? 0
  const results = counts.filter((c) => c.kind !== 'unknown').map((c) => `${c.label} ${c.count}`)
  const terminals = Object.values(tabs)
    .flatMap((t) => t.tabs)
    .filter((t) => t.kind === 'terminal' && t.state === 'open').length
  // 처음 불러오는 동안은 없다고 하지 않는다
  const checking = !loaded || servers.some((s) => shownKind(statusOf(statuses, s.id), online) === 'checking')
  const parts = !features.serverStatus
    ? [`서버 ${servers.length}대`, ...(results.length > 0 ? results : servers.length > 0 ? ['연결 확인 전'] : [])]
    : [connected > 0 ? `서버 ${connected}대 연결` : checking ? '서버 확인 중' : '연결된 서버 없음']
  if (terminals > 0) parts.push(`터미널 ${terminals}`)
  if (transfers > 0) parts.push(`전송 ${transfers}`)

  return (
    <footer className="flex h-status-height flex-none items-center gap-2 border-t border-line bg-surface-sunken px-3.5 text-caption text-ink-muted">
      <span
        aria-hidden="true"
        className={connected > 0 ? 'size-1.5 rounded-full bg-success' : 'size-1.5 rounded-full border border-ink-muted'}
      />
      <span className="min-w-0 truncate">{parts.join(' · ')}</span>
      {/* 비밀값이 보호되지 않는 상태라 계속 보인다 */}
      {window.api.testData && <span className="flex-none text-warning">시험용 데이터</span>}
      <span className="ml-auto flex flex-none gap-4">
        <span>
          {inSettings ? '설정은 바로 저장돼요' : features.serverStatus && seconds !== undefined && `상태 ${seconds}초마다`}
        </span>
        {version && <span>v{version}</span>}
      </span>
    </footer>
  )
}
