// Tailscale 기기 목록의 줄과, 다시 읽었을 때 사용자가 고친 것을 남기는 규칙. 줄은 IP로 구분하고, 같은 기기인지는 ID와 전체 이름으로 본다
import type { TailscaleImportDevice, TailscaleList } from '../../../../shared/models/importFrom'
import type { Server } from '../../../../shared/models/server'
import { sameAddress } from '../../../../shared/rules/serverRules'
import { freeName } from './importRows'

type Saved = Pick<Server, 'name' | 'host' | 'port'>

export interface DeviceRow {
  device: TailscaleImportDevice
  /** 저장할 이름 */
  name: string
  state: 'addable' | 'added' | 'blocked'
}

export function deviceRows(devices: TailscaleImportDevice[], servers: Saved[]): DeviceRow[] {
  const taken = new Set(servers.map((s) => s.name.trim().toLowerCase()))
  return devices.map((device) => {
    // 사용자는 보지 않는다. 여기서는 아직 정해지지 않았다
    const added = device.addresses.some((host) => servers.some((s) => sameAddress(s, { host, port: 22 })))
    const state = device.blocked ? 'blocked' : added ? 'added' : 'addable'
    if (state !== 'addable') return { device, name: device.name, state }
    const name = freeName(device.name, taken)
    taken.add(name.toLowerCase())
    return { device, name, state }
  })
}

export interface TailscaleInputs {
  list: TailscaleList | null
  /** 마지막 읽기가 실패해서 앞의 목록을 보이고 있다 */
  stale: boolean
  /** 고른 기기의 IP */
  selected: string[]
  /** 사용자가 무엇이든 고친 적이 있다. 없으면 읽을 때마다 처음처럼 고른다 */
  picked: boolean
  /** 아래 넷의 열쇠는 IP */
  users: Record<string, string>
  /** 키 id, 'agent', 'password' */
  auths: Record<string, string>
  passwords: Record<string, string>
  errors: Record<string, { user?: string; password?: string }>
  /** 마지막으로 본 tailnet과 기기들(IP → 신원). 꺼진 동안에 바뀐 것을 알려고 남긴다 */
  seen: { tailnet: string; devices: Record<string, string> } | null
}

const only = <T,>(record: Record<string, T>, ips: Set<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([ip]) => ips.has(ip)))

/** IP는 다른 기기로 넘어갈 수 있다 */
const identity = ({ id, dns, name }: TailscaleImportDevice): string => `${id}\n${dns || name}`

const NOTHING = { selected: [], picked: false, users: {}, auths: {}, passwords: {}, errors: {} }

/**
 * 새로 읽은 것을 받는다. 없어진 기기와, 같은 IP의 다른 기기가 된 것은 고친 것을 버린다.
 * tailnet이 바뀌면 모두 버린다. 그 밖에는 사용자가 고친 것 그대로
 */
export function afterRead(form: TailscaleInputs, next: TailscaleList, servers: Saved[]): Partial<TailscaleInputs> {
  const before = form.list?.state === 'on' ? form.list : null
  // 한 번 못 읽었다고 입력하던 화면을 치우지 않는다
  if (next.state === 'unreadable' && before) return { stale: true }
  // 꺼진 동안에는 입력을 그대로 둔다
  if (next.state !== 'on') return { list: next, stale: false }

  // 앞에 보인 순서를 지킨다. 줄이 자리를 옮기면 입력하던 칸의 포커스가 풀릴 수 있다
  const at = new Map(before?.devices.map((d, i) => [d.ip, i]))
  const devices = [...next.devices].sort((a, b) => (at.get(a.ip) ?? Infinity) - (at.get(b.ip) ?? Infinity) || 0)
  const same = !form.seen || form.seen.tailnet === next.tailnet
  const kept: TailscaleInputs = same ? form : { ...form, ...NOTHING }
  const known = same ? form.seen?.devices : undefined
  const ips = new Set(devices.filter((d) => known?.[d.ip] === undefined || known[d.ip] === identity(d)).map((d) => d.ip))
  return {
    list: { ...next, devices },
    stale: false,
    picked: kept.picked,
    selected: kept.picked
      ? kept.selected.filter((ip) => ips.has(ip))
      : deviceRows(devices, servers)
          .filter((row) => row.state === 'addable' && row.device.online && row.device.owner === 'mine')
          .map((row) => row.device.ip),
    users: only(kept.users, ips),
    auths: only(kept.auths, ips),
    passwords: only(kept.passwords, ips),
    errors: only(kept.errors, ips),
    seen: { tailnet: next.tailnet, devices: Object.fromEntries(devices.map((d) => [d.ip, identity(d)])) }
  }
}
