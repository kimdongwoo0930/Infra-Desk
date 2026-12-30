// 언제 켜지고 꺼지는지. 깜빡이지 않게 꺼지는 선은 켜지는 선보다 낮다. 순수한 계산
import type { CheckKind, DiskGrowth, DiskUsage, ServerCheck } from '../../../shared/models/overview'
import { usageDangerPercent } from '../../../shared/config/usage'
import { checkOffBelowPercent, growthCheckDays, inodeCheckPercent, slowOffOverMs, slowOffTimes, slowOverMs, slowTimes } from '../../config/monitoring'

/** 켜져 있던 것(on)은 선이 낮다 */
export const over = (percent: number, line: number, on: boolean): boolean =>
  on ? percent >= line - Math.min(checkOffBelowPercent, line / 2) : percent >= line

export function slow(nowMs: number, usualMs: number, on: boolean): boolean {
  if (!on) return nowMs >= usualMs * slowTimes && nowMs - usualMs >= slowOverMs
  return nowMs >= Math.max(usualMs * slowOffTimes, usualMs + slowOffOverMs)
}

/** 같은 것인지 가르는 이름. 마운트마다 따로다 */
export const checkKey = (check: Pick<ServerCheck, 'kind' | 'mount'>): string => (check.mount === undefined ? check.kind : `${check.kind} ${check.mount}`)

/** 값만 있고 since가 없는 것 */
export type Found = Omit<ServerCheck, 'since' | 'shared'>

const percentOf = (part: number, whole: number): number => (part / whole) * 100
/** 화면에 적는 정수. 디스크 카드·홈의 표와 같은 셈이어야 같은 값이 두 수로 보이지 않는다 */
export const whole = Math.round

/** 디스크·inode·곧 가득 참. 창이 필요 없다. on은 앞에 켜져 있던 것의 key */
export function diskChecks(disks: readonly DiskUsage[], growth: DiskGrowth | undefined, diskLine: number, on: ReadonlySet<string>): Found[] {
  const found: Found[] = []
  const soon = growth?.fullInDays !== undefined && growth.fullInDays <= growthCheckDays ? growth : undefined
  let merged = false
  for (const { mount, used, total, available, inodes } of disks) {
    if (total <= 0) continue
    const percent = percentOf(used, total)
    if (over(percent, diskLine, on.has(checkKey({ kind: 'disk', mount })))) {
      merged ||= soon?.mount === mount
      found.push({
        kind: 'disk',
        mount,
        percent: whole(percent),
        free: Math.max(0, available ?? total - used),
        ...(whole(percent) >= usageDangerPercent && { danger: true }),
        ...(soon?.mount === mount && { fullInDays: soon.fullInDays, bytesPerDay: soon.bytesPerDay })
      })
    }
    if (inodes && inodes.total > 0) {
      const share = percentOf(inodes.used, inodes.total)
      if (over(share, inodeCheckPercent, on.has(checkKey({ kind: 'inode', mount })))) found.push({ kind: 'inode', mount, percent: whole(share) })
    }
  }
  // 떼어 낸 디스크의 옛 기록은 말하지 않는다
  if (soon && !merged && disks.some((d) => d.mount === soon.mount)) found.push({ kind: 'growth', mount: soon.mount, fullInDays: soon.fullInDays, bytesPerDay: soon.bytesPerDay })
  return found
}

/**
 * diskChecks가 판단할 수 있는 것의 key. 마운트마다 따로다. "곧 가득 참"은 기록이 그 마운트의 남은 날을
 * 말해 줄 때만 안다. 없으면 모르는 것이지 해당하지 않는 것이 아니다
 */
export function diskKeys(disks: readonly DiskUsage[], growth: DiskGrowth | undefined): string[] {
  return disks.flatMap(({ mount, total, inodes }) => {
    if (total <= 0) return []
    const known = growth?.mount === mount && growth.fullInDays !== undefined && growth.fullInDays > growthCheckDays
    return [checkKey({ kind: 'disk', mount }), ...(inodes && inodes.total > 0 ? [checkKey({ kind: 'inode', mount })] : []), ...(known ? [checkKey({ kind: 'growth', mount })] : [])]
  })
}

/** 심한 차례: 빨간 것 먼저, 그다음은 종류 */
const RANK: CheckKind[] = ['drops', 'disk', 'inode', 'memory', 'cpu', 'slow', 'loss', 'iowait', 'steal', 'growth']
export const bySeverity = (a: ServerCheck, b: ServerCheck): number =>
  Number(b.danger ?? false) - Number(a.danger ?? false) || RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || (b.percent ?? 0) - (a.percent ?? 0)

/** 내 인터넷인지 서버인지 가를 수 있는 것 */
export const NETWORK: ReadonlySet<CheckKind> = new Set(['slow', 'loss', 'drops'])

/**
 * 네트워크 문제가 있는 서버가 둘 이상이고 본 서버의 절반을 넘으면 이 컴퓨터의 인터넷일 수 있다.
 * considered는 연결된 서버와 방금 끊긴 서버
 */
export function sharedTrouble(considered: readonly string[], checksOf: (id: string) => readonly { kind: CheckKind }[]): boolean {
  const troubled = considered.filter((id) => checksOf(id).some((c) => NETWORK.has(c.kind))).length
  return troubled >= 2 && troubled * 2 > considered.length
}
