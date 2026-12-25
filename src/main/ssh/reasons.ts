// 연결 확인이 실패한 이유를 사용자가 읽을 글과 안내로 바꾼다. 글은 여기에만 둔다
import type { Os } from '../../shared/os'
import { isTailscaleName } from '../../shared/serverRules'

export type DnsReason = 'not-found' | 'dns-unavailable' | 'timeout' | 'invalid' | 'cancelled' | 'unknown'
export type PortReason = 'refused' | 'timeout' | 'unreachable' | 'cancelled' | 'unknown'

export interface Failure<Reason extends string> {
  reason: Reason
  detail: string
  hints: string[]
}

/** 안내가 달라지는 주소의 종류 */
export type AddressKind = 'local' | 'lan' | 'tailscale' | 'public'

/** address는 IP, host는 사용자가 적은 것 */
export function addressKind(host: string, address: string): AddressKind {
  const ip = address.toLowerCase().replace(/^::ffff:(?=\d)/, '')
  // Tailscale의 IPv6 주소는 fd7a:115c:a1e0::/48. 아래의 사설 대역(fc00::/7)보다 먼저 본다
  if (isTailscaleName(host) || isTailscaleName(ip) || ip.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
  if (ip === '::1' || ip.startsWith('127.')) return 'local'
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return 'lan'
  if (/^(fe[89ab]|f[cd])[0-9a-f]{0,2}:/.test(ip)) return 'lan'
  return 'public'
}

export const INVALID_HOST: Failure<'invalid'> = {
  reason: 'invalid',
  detail: '-로 시작하는 주소나 사용자로는 연결하지 않아요',
  hints: ['주소와 사용자 앞의 -를 지워 주세요']
}

export const CANCELLED = { reason: 'cancelled' as const, detail: '취소했어요', hints: [] as string[] }

const NETWORK_HINTS = ['이 컴퓨터가 인터넷에 연결돼 있는지', 'DNS 설정이나 VPN이 이름 찾기를 막고 있지 않은지']

/** code는 dns.lookup의 오류 코드. 시간 초과는 'ETIMEDOUT' */
export function dnsFailure(code: string, host: string, seconds: number): Failure<DnsReason> {
  const name = host.toLowerCase().replace(/\.$/, '')
  switch (code) {
    case 'ENOTFOUND':
    case 'ENODATA': {
      const hints = ['주소에 오타가 없는지']
      // macOS는 인터넷이 끊겨도 "이름 없음"으로 답한다
      if (name.endsWith('.local')) hints.push('서버가 켜져 있고 이 컴퓨터와 같은 네트워크에 있는지')
      else if (name.endsWith('.ts.net') || !name.includes('.')) hints.push('Tailscale 이름이면 Tailscale이 켜져 있는지')
      else hints.push('이 컴퓨터가 인터넷에 연결돼 있는지')
      return { reason: 'not-found', detail: '주소를 찾을 수 없어요', hints }
    }
    case 'EAI_AGAIN':
      return { reason: 'dns-unavailable', detail: '이 컴퓨터에서 이름 찾기가 되지 않아요', hints: NETWORK_HINTS }
    case 'ETIMEDOUT':
      return { reason: 'timeout', detail: `${seconds}초 동안 주소를 찾지 못했어요`, hints: NETWORK_HINTS }
    default:
      return { reason: 'unknown', detail: '주소를 찾다가 문제가 생겼어요', hints: NETWORK_HINTS }
  }
}

export interface PortTarget {
  host: string
  /** 실패한 주소 */
  address: string
  port: number
  seconds: number
  os: Os
}

/** code는 연결의 오류 코드. 시간 초과는 'ETIMEDOUT' */
export function portFailure(code: string, { host, address, port, seconds, os }: PortTarget): Failure<PortReason> {
  const kind = addressKind(host, address)
  if (code === 'ECONNREFUSED') {
    return { reason: 'refused', detail: `${port}번 포트가 연결을 거부했어요`, hints: refusedHints(kind, port) }
  }
  if (code === 'ETIMEDOUT') {
    return {
      reason: 'timeout',
      detail: `${port}번 포트에 연결할 수 없어요 · ${seconds}초 동안 응답이 없었어요`,
      hints: silentHints(kind, port)
    }
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    const hints = unreachableHints(kind, address)
    // macOS에서 이 권한이 꺼진 앱은 같은 네트워크의 기기에 "가는 길 없음"으로 실패한다.
    // Apple 문서에 오류 코드는 없어서 단정하지 않는다
    if (os === 'mac' && code === 'EHOSTUNREACH' && kind === 'lan') {
      hints.unshift(
        '"로컬 네트워크" 권한이 꺼져 있어서일 수 있어요. 시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 InfraDesk를 켜 주세요'
      )
    }
    return { reason: 'unreachable', detail: '서버까지 가는 길이 없어요', hints }
  }
  // 모르는 코드는 화면에 그대로 보이지 않는다
  return { reason: 'unknown', detail: `${port}번 포트에 연결하지 못했어요`, hints: silentHints(kind, port) }
}

function refusedHints(kind: AddressKind, port: number): string[] {
  const hints = ['서버에서 SSH(sshd)가 켜져 있는지', `SSH 포트가 ${port}번이 맞는지`]
  if (kind === 'public') hints.push(`서버의 방화벽이 ${port}번을 거부하고 있지 않은지`)
  else hints.push('서버가 맥이면 시스템 설정의 "원격 로그인"이 켜져 있는지')
  return hints
}

function silentHints(kind: AddressKind, port: number): string[] {
  switch (kind) {
    case 'public':
      return [
        `OCI라면 보안 목록(Security List)에서 ${port}번 포트가 열려 있는지`,
        `서버 안의 방화벽(iptables, ufw)이 ${port}번을 막고 있지 않은지`,
        '서버가 켜져 있고 주소가 바뀌지 않았는지'
      ]
    case 'lan':
      return [
        '서버가 켜져 있고 잠자기 상태가 아닌지',
        '이 컴퓨터와 같은 네트워크에 있는지',
        `서버의 방화벽이 ${port}번을 막고 있지 않은지`
      ]
    case 'tailscale':
      return [
        '이 컴퓨터와 서버의 Tailscale이 켜져 있는지',
        '서버가 켜져 있고 잠자기 상태가 아닌지',
        `tailnet ACL이 ${port}번 접속을 허용하는지`
      ]
    case 'local':
      return [`이 컴퓨터의 ${port}번에서 SSH 서버가 응답하는지`]
  }
}

function unreachableHints(kind: AddressKind, address: string): string[] {
  switch (kind) {
    case 'lan':
      return ['이 컴퓨터와 같은 네트워크에 있는지', 'VPN을 켰다면 집 안 주소를 막고 있지 않은지']
    case 'tailscale':
      return ['이 컴퓨터의 Tailscale이 켜져 있는지']
    case 'local':
      return ['주소가 맞는지']
    case 'public': {
      const hints = ['이 컴퓨터가 인터넷에 연결돼 있는지', '주소가 맞는지']
      if (address.includes(':')) hints.push('지금 네트워크에서 IPv6를 쓸 수 있는지')
      return hints
    }
  }
}

/** code는 client.ts의 HandshakeFailure ('rejected'와 'cancelled'는 따로) */
export function handshakeFailure(code: string, seconds: number): { detail: string; hints: string[] } {
  const port = 'SSH 포트 번호가 맞는지 (보통 22번이에요)'
  switch (code) {
    case 'not-ssh':
      return { detail: '이 포트는 SSH 서버가 아니에요', hints: [port] }
    case 'closed-early':
      return {
        detail: '서버가 인사말을 보내기 전에 연결을 끊었어요',
        hints: ['접속이 많거나 잠깐 막혔을 수 있어요. 잠시 뒤에 다시 해 주세요', '로그인에 여러 번 실패하면 서버가 막기도 해요 (fail2ban 등)', port]
      }
    case 'silent':
      return { detail: `${seconds}초 동안 서버가 아무 응답도 하지 않았어요`, hints: [port, '서버가 너무 바쁘지 않은지'] }
    case 'stalled':
      return { detail: `${seconds}초 안에 서버와 암호 연결을 맺지 못했어요`, hints: ['네트워크가 느리면 설정에서 연결 확인 시간 제한을 늘려 주세요'] }
    case 'no-common':
      return {
        detail: '서버와 서로 맞는 암호 방식이 없어요',
        hints: ['서버의 SSH가 오래됐을 수 있어요. SHA-1을 쓰는 ssh-rsa와 ssh-dss는 받지 않아요']
      }
    case 'bad-signature':
      return {
        detail: '서버가 이 키의 주인인지 확인되지 않아 연결을 막았어요',
        hints: ['누군가 연결을 가로챘을 수 있어요. 다른 네트워크에서 다시 확인해 주세요']
      }
    case 'closed':
      return { detail: '서버가 연결을 끊었어요', hints: ['잠시 뒤에 다시 해 주세요'] }
    default:
      return { detail: '서버와 암호 연결을 맺지 못했어요', hints: ['잠시 뒤에 다시 해 주세요'] }
  }
}

const CHANGED_HINTS = ['서버를 다시 설치했거나 주소가 다른 서버로 넘어갔을 수 있어요', '그런 일이 없었다면 누군가 연결을 가로챘을 수 있어요']

/** 지문 때문에 막은 이유. judge.ts의 block 이유 */
export const BLOCKED = {
  'changed-app': { detail: '전에 신뢰한 키와 달라서 연결을 막았어요', hints: CHANGED_HINTS },
  'changed-known': { detail: 'known_hosts에 있는 키와 달라서 연결을 막았어요', hints: CHANGED_HINTS },
  revoked: { detail: 'known_hosts에서 취소한(@revoked) 키라서 연결을 막았어요', hints: ['서버 관리자에게 새 키를 확인해 주세요'] },
  'stored-broken': {
    detail: '저장된 지문의 형식이 잘못돼서 연결을 막았어요',
    hints: ['이 서버를 목록에서 삭제한 뒤 다시 추가해 주세요']
  },
  'changed-while-trusting': {
    detail: '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요',
    hints: ['처음부터 다시 확인해 주세요', ...CHANGED_HINTS]
  }
}

export const HOST_KEY_ASK = '처음 연결하는 서버예요. 아래 지문이 서버의 것이 맞는지 확인해 주세요'
export const HOST_KEY_ASK_OTHER_TYPE =
  'known_hosts에는 이 서버의 다른 종류 키만 있어요. 아래 지문이 서버의 것이 맞는지 확인해 주세요'
export const HOST_KEY_PASSED = {
  app: '전에 신뢰한 지문과 같아요',
  known_hosts: 'known_hosts에 있는 지문과 같아요',
  user: '확인해 주신 지문과 같아요'
}
