import type { ServerStatus } from '../../../../shared/models'
import { cx } from './cx'

const looks: Record<ServerStatus['kind'], string> = {
  // 아직 읽는 기능이 없는 상태는 채운 회색
  unknown: 'bg-line-control',
  connected: 'bg-success',
  verified: 'bg-success',
  'trust-needed': 'bg-warning',
  'input-needed': 'bg-warning',
  'key-changed': 'bg-danger',
  checking: 'border border-dashed border-ink-muted',
  unreachable: 'border border-ink-muted',
  'tailscale-off': 'border border-ink-muted',
  'auth-failed': 'bg-warning'
}

/** label은 상태 이름. 옆에 같은 글이 보이면 decorative를 켠다 */
export function StatusDot({
  status,
  label,
  decorative
}: {
  status: ServerStatus['kind']
  label: string
  decorative?: boolean
}) {
  return (
    <span
      className={cx('inline-block size-2 flex-none rounded-full', looks[status])}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label, title: label })}
    />
  )
}
