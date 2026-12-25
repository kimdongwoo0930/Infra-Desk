// `tailscale status --json`의 출력 → 화면에 보일 것만. 어떤 값도 믿지 않는다.
// 사람의 정보(`User`, 이메일, tailnet의 Name)는 읽지 않는다
import { printable } from '../../../shared/rules/text'
import { isIPv4 } from 'node:net'
import { nameMaxChars } from '../../../shared/config/limits'
import { isTailscaleName } from '../../../shared/rules/serverRules'
import { tailscaleDevicesMax } from '../../config/importFrom'
import type { TailscaleImportDevice, TailscaleList } from './types'

type Raw = Record<string, unknown>

const object = (value: unknown): Raw | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Raw) : undefined)

/** 제어 문자, 방향을 바꾸거나 보이지 않는 글자를 빼고 자른다 */
const clean = (value: unknown, max = nameMaxChars): string =>
  typeof value === 'string' ? printable(value.slice(0, 1024)).trim().slice(0, max) : ''

const OS: Record<string, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows', ios: 'iOS', android: 'Android', tvos: 'tvOS' }
const MOBILE = new Set(['iOS', 'Android', 'tvOS'])

const BLOCKED = {
  'this-device': '이 기기예요',
  mobile: '휴대폰과 태블릿은 추가할 수 없어요',
  windows: 'Windows 기기는 아직 추가할 수 없어요'
} as const

interface Found {
  self: boolean
  dns: string
  device: Omit<TailscaleImportDevice, 'name' | 'blocked'>
  host: string
}

function deviceOf(value: unknown, self: boolean): Found | undefined {
  const raw = object(value)
  // ShareeNode는 남이 나눠 준 것에 붙어 들어온 기기, Location이 있으면 Mullvad 출구
  if (!raw || (!self && (raw['ShareeNode'] === true || object(raw['Location'])))) return undefined
  const ips = Array.isArray(raw['TailscaleIPs']) ? raw['TailscaleIPs'] : []
  const ip = ips.find((a): a is string => typeof a === 'string' && isIPv4(a) && isTailscaleName(a))
  const dns = clean(raw['DNSName'], 253).replace(/\.$/, '')
  const host = clean(raw['HostName'])
  if (!ip || (!dns && !host)) return undefined
  const os = clean(raw['OS'], 32)
  const name = OS[os.toLowerCase()] ?? os
  const online = raw['Online'] === true
  const seen = typeof raw['LastSeen'] === 'string' ? Date.parse(raw['LastSeen']) : NaN
  const keys = raw['sshHostKeys']
  return {
    self,
    dns,
    host,
    device: {
      ip,
      os: name,
      online,
      // 모르면 0001년으로 온다
      ...(!online && seen > 0 && { lastSeenAt: seen }),
      ssh: Array.isArray(keys) && keys.length > 0,
      mobile: MOBILE.has(name)
    }
  }
}

function devicesOf(root: Raw): TailscaleImportDevice[] {
  const peers = Object.values(object(root['Peer']) ?? {}).slice(0, tailscaleDevicesMax)
  const found = [deviceOf(root['Self'], true), ...peers.map((peer) => deviceOf(peer, false))].filter((d) => d !== undefined)
  const first = ({ dns, host }: Found): string => dns.split('.')[0]!.slice(0, nameMaxChars) || host
  const count = new Map<string, number>()
  for (const item of found) count.set(first(item).toLowerCase(), (count.get(first(item).toLowerCase()) ?? 0) + 1)
  return found
    .map((item) => {
      const { self, device } = item
      const name = count.get(first(item).toLowerCase())! > 1 && item.dns ? item.dns.slice(0, nameMaxChars) : first(item)
      const reason: keyof typeof BLOCKED | undefined = self ? 'this-device' : device.mobile ? 'mobile' : device.os === 'Windows' ? 'windows' : undefined
      return { self, value: { name, ...device, ...(reason && { blocked: { reason, message: BLOCKED[reason] } }) } }
    })
    .sort((a, b) => Number(b.self) - Number(a.self) || a.value.name.localeCompare(b.value.name))
    .map((item) => item.value)
}

/** JSON이 아니거나 모양이 다르면 undefined */
export function parseStatus(text: string, localUser: string): TailscaleList | undefined {
  let root: Raw | undefined
  try {
    root = object(JSON.parse(text))
  } catch {
    return undefined
  }
  if (!root) return undefined
  switch (root['BackendState']) {
    case 'Running': {
      const tailnet = clean(object(root['CurrentTailnet'])?.['MagicDNSSuffix'] ?? root['MagicDNSSuffix'], 253)
      return { state: 'on', tailnet, suggestedUser: localUser, devices: devicesOf(root) }
    }
    case 'Stopped':
    case 'Starting':
    case 'NoState':
      return { state: 'off' }
    case 'NeedsLogin':
      return { state: 'logged-out', approval: false }
    case 'NeedsMachineAuth':
      return { state: 'logged-out', approval: true }
    default:
      return undefined
  }
}
