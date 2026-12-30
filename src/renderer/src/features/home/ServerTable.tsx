// 홈의 "모든 서버" 표. 그룹마다 나누고, 줄을 누르면 그 서버의 개요로 간다. 좁으면 디스크, 메모리 차례로 뺀다.
// 값은 연결된 서버만이고 일반 간격마다 바뀐다(홈은 더 자주 읽어 달라고 하지 않는다)
import type { Server, ServerGroup } from '../../../../shared/models'
import { cx } from '../../components/ui/cx'
import { StatusDot } from '../../components/ui/StatusDot'
import { UsageBar } from '../../components/ui/UsageBar'
import { recoverFocus } from '../../lib/focus'
import { useOnline } from '../../lib/online'
import { shownKind, statusLabel, statusOf, type StatusKind } from '../../lib/status'
import { serversInGroup, useData } from '../../stores/data'
import { CheckMark } from '../checks/CheckMark'
import { selectServer, useUi } from '../../stores/ui'

const MEMORY = 'hidden @[34rem]:table-cell'
const DISK = 'hidden @[42rem]:table-cell'
const CELL = 'h-10.5 px-3 whitespace-nowrap first:pl-4 last:pr-4'

/** 상태 글의 색. 색은 손봐야 하는 것에만 */
const TONE: Partial<Record<StatusKind, string>> = {
  'auth-failed': 'text-warning',
  'trust-needed': 'text-warning',
  'input-needed': 'text-warning',
  'key-changed': 'text-danger'
}

export function ServerTable() {
  const servers = useData((s) => s.servers)
  const groups = useData((s) => s.groups)
  const head = 'h-7.5 px-3 text-label font-semibold whitespace-nowrap text-ink-muted first:pl-4 last:pr-4'
  return (
    <section className="@container min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
      <h2 className="px-4 py-3 text-body font-bold">모든 서버</h2>
      <table aria-label="모든 서버" className="w-full table-fixed border-collapse text-left text-body">
        <thead>
          <tr className="bg-surface-sunken">
            <th scope="col" className={head}>
              이름
            </th>
            <th scope="col" className={cx(head, 'w-32')}>
              상태
            </th>
            <th scope="col" className={cx(head, 'w-31')}>
              CPU
            </th>
            <th scope="col" className={cx(head, 'w-31', MEMORY)}>
              메모리
            </th>
            <th scope="col" className={cx(head, 'w-31', DISK)}>
              디스크
            </th>
            <th scope="col" className={cx(head, 'w-22')}>
              열린 탭
            </th>
          </tr>
        </thead>
        {groups.map((group) => (
          <Group key={group.id} group={group} servers={serversInGroup(servers, group.id)} />
        ))}
      </table>
    </section>
  )
}

function Group({ group, servers }: { group: ServerGroup; servers: Server[] }) {
  if (servers.length === 0) return null
  return (
    <tbody>
      {/* 뺀 칸은 여기서도 빼야 한다. 한 칸으로 합치면 없는 칸이 다시 생겨 이름이 눌린다 */}
      <tr className="border-t border-line">
        <th scope="rowgroup" colSpan={3} title={group.name} className="truncate px-4 pt-2.5 pb-1.5 text-small font-semibold text-ink-muted">
          {group.name} · {servers.length}
        </th>
        <td className={MEMORY} />
        <td className={DISK} />
        <td />
      </tr>
      {servers.map((server) => (
        <Row key={server.id} server={server} />
      ))}
    </tbody>
  )
}

function Row({ server }: { server: Server }) {
  const shown = shownKind(useData((s) => statusOf(s.statuses, server.id)), useOnline())
  const label = useData((s) => statusLabel(shown, s.statuses[server.id]))
  const summary = useData((s) => s.summaries[server.id])
  const open = useUi((s) => s.tabs[server.id]?.tabs.filter((t) => t.kind !== 'overview').length ?? 0)
  const values = shown === 'connected' ? summary : undefined
  return (
    // 줄의 어디를 눌러도. 키보드는 이름의 버튼으로
    <tr
      onClick={() => {
        selectServer(server.id, 'overview')
        recoverFocus()
      }}
      className={cx('cursor-pointer border-t border-line hover:bg-surface-hover', shown !== 'connected' && 'text-ink-secondary')}
    >
      <td className={CELL}>
        <span className="flex min-w-0 items-center gap-2.5">
          <StatusDot status={shown} label={label} decorative />
          <button type="button" title={server.name} className="min-w-0 cursor-pointer truncate rounded-sm text-left font-semibold text-ink">
            {server.name}
          </button>
        </span>
      </td>
      <td className={cx(CELL, TONE[shown] ?? 'text-ink-secondary')}>
        <span className="flex items-center gap-1.5">
          <span title={label} className="min-w-0 truncate">
            {label}
          </span>
          <CheckMark checks={summary?.checks} focusable />
        </span>
      </td>
      <Usage name={`${server.name} CPU`} percent={values?.cpuPercent} />
      <Usage name={`${server.name} 메모리`} percent={values?.memoryPercent} className={MEMORY} />
      <Usage name={`${server.name} 디스크`} percent={values?.diskPercent} className={DISK} />
      <td className={cx(CELL, open ? 'text-ink-secondary' : 'text-ink-muted')}>{open ? `${open}개` : '—'}</td>
    </tr>
  )
}

function Usage({ name, percent, className }: { name: string; percent: number | undefined; className?: string }) {
  return (
    <td className={cx(CELL, className)}>
      {percent === undefined ? (
        <span className="text-ink-muted">—</span>
      ) : (
        <span className="flex items-center gap-2">
          <span className="w-10 flex-none text-right text-ink tabular-nums">{percent}%</span>
          <span aria-hidden="true" className="w-12 flex-none">
            <UsageBar label={name} percent={percent} />
          </span>
        </span>
      )}
    </td>
  )
}
