// 연결 확인이 실패한 이유를 사용자가 읽을 글과 안내로 바꾼다. 글은 여기에만 둔다
import { shown } from '../../../shared/rules/text'
import { isOnePassword } from '../../../shared/rules/agentName'
import { computerName, type Os } from '../../../shared/config/os'
import { platform } from '../../system/platform'
import { addressKind, type AddressKind } from '../../../shared/rules/serverRules'

export { addressKind, type AddressKind }

export type DnsReason = 'not-found' | 'dns-unavailable' | 'timeout' | 'invalid' | 'cancelled' | 'unknown'
export type PortReason = 'refused' | 'timeout' | 'unreachable' | 'cancelled' | 'unknown'

export interface Failure<Reason extends string> {
  reason: Reason
  detail: string
  hints: string[]
  todo?: string[]
}

export const INVALID_HOST: Failure<'invalid'> = {
  reason: 'invalid',
  detail: '-로 시작하는 주소나 사용자로는 연결하지 않아요',
  hints: [],
  todo: ['주소와 사용자 앞의 -를 지워 주세요']
}

export const CANCELLED = { reason: 'cancelled' as const, detail: '취소했어요', hints: [] as string[] }

const LATER = '잠시 뒤에 다시 해 주세요'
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
    const permission = os === 'mac' && code === 'EHOSTUNREACH' && kind === 'lan'
    if (permission) hints.unshift('"로컬 네트워크" 권한이 꺼져 있어서일 수 있어요')
    return {
      reason: 'unreachable',
      detail: '서버까지 가는 길이 없어요',
      hints,
      ...(permission && { todo: ['시스템 설정 → 개인정보 보호 및 보안 → 로컬 네트워크에서 InfraDesk를 켜 주세요'] })
    }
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
export function handshakeFailure(code: string, seconds: number): Text & { fix?: 'port' } {
  const port = 'SSH 포트 번호가 맞는지 (보통 22번이에요)'
  switch (code) {
    case 'not-ssh':
      return { detail: '이 포트는 SSH 서버가 아니에요', hints: [port], fix: 'port' }
    case 'closed-early':
      return {
        detail: '서버가 인사말을 보내기 전에 연결을 끊었어요',
        hints: ['접속이 많거나 잠깐 막혔을 수 있어요', '로그인에 여러 번 실패하면 서버가 막기도 해요 (fail2ban 등)', port],
        todo: [LATER]
      }
    case 'silent':
      return { detail: `${seconds}초 동안 서버가 아무 응답도 하지 않았어요`, hints: [port, '서버가 너무 바쁘지 않은지'], fix: 'port' }
    case 'stalled':
      return { detail: `${seconds}초 안에 서버와 암호 연결을 맺지 못했어요`, hints: ['네트워크가 느릴 수 있어요'], todo: ['설정에서 연결 확인 시간 제한을 늘려 주세요'] }
    case 'no-common':
      return {
        detail: '서버와 서로 맞는 암호 방식이 없어요',
        hints: ['서버의 SSH가 오래됐을 수 있어요. SHA-1을 쓰는 ssh-rsa와 ssh-dss는 받지 않아요']
      }
    case 'bad-signature':
      return {
        detail: '서버가 이 키의 주인인지 확인되지 않아 연결을 막았어요',
        hints: ['누군가 연결을 가로챘을 수 있어요'],
        todo: ['다른 네트워크에서 다시 확인해 주세요']
      }
    case 'closed':
      return { detail: '서버가 연결을 끊었어요', hints: [], todo: [LATER] }
    default:
      return { detail: '서버와 암호 연결을 맺지 못했어요', hints: [], todo: [LATER] }
  }
}

export const CHANGED_WHILE_CONNECTED = '연결한 뒤에 서버가 다른 키를 내밀어 끊었어요'

const CHANGED_HINTS = [
  '내가 이 서버를 다시 설치했거나 새로 만든 게 아니면 신뢰하지 마세요',
  '같은 주소의 다른 기기나 다른 사람의 서버가 답했거나, 누군가 연결을 가로챘을 수 있어요'
]

/** 지문 때문에 막은 이유. judge.ts의 block 이유 */
export const BLOCKED = {
  'changed-app': { detail: '전에 신뢰한 키와 달라서 연결을 막았어요', hints: CHANGED_HINTS },
  'changed-known': { detail: 'known_hosts에 있는 키와 달라서 연결을 막았어요', hints: CHANGED_HINTS },
  revoked: { detail: 'known_hosts에서 취소한(@revoked) 키라서 연결을 막았어요', hints: [], todo: ['서버의 호스트 키를 새로 만들거나, 잘못 취소했으면 ~/.ssh/known_hosts의 @revoked 줄을 지워 주세요'] },
  'stored-broken': {
    detail: '저장된 지문의 형식이 잘못돼서 연결을 막았어요',
    hints: [],
    todo: ['이 서버를 목록에서 삭제한 뒤 다시 추가해 주세요']
  },
  'changed-while-trusting': {
    detail: '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요',
    hints: CHANGED_HINTS,
    todo: ['누군가 연결을 가로채는 것일 수 있어요. 처음부터 다시 확인해 주세요']
  }
}

/** 서버 추가에서 known_hosts의 키와 달라 막혔을 때. command가 없으면 복사해 칠 만한 주소가 아니다 */
export const forgetKnownKey = (command: string | undefined): string =>
  command
    ? `서버를 다시 설치한 게 맞다면 터미널에서 ${command} 로 옛 키를 지운 뒤 다시 확인해 주세요`
    : '서버를 다시 설치한 게 맞다면 ~/.ssh/known_hosts에서 이 서버의 옛 키를 지운 뒤 다시 확인해 주세요'

/** 서버 추가에서 앱이 신뢰한 키와 달라 막혔을 때 */
export const seeSavedServers = (names: string[]): string => `저장된 서버 ${quoted(names)}의 개요에서 [바뀐 키 보기]로 확인해 주세요`

const quoted = (names: string[]): string => names.map((name) => `'${name}'`).join(', ')

/** 같은 주소의 다른 서버에 저장한 지문이 깨졌을 때 */
export const brokenElsewhere = (names: string[]): { detail: string; todo: string[] } => ({
  detail: `${quoted(names)} 서버의 저장된 지문의 형식이 잘못돼서 연결을 막았어요`,
  todo: [`${quoted(names)} 서버를 목록에서 삭제한 뒤 다시 추가해 주세요`]
})

/** 같은 주소의 다른 서버에서 신뢰한 키와 다를 때 */
export const differsFrom = (names: string[]): string => `${quoted(names)} 서버에서 신뢰한 키와 달라서 연결을 막았어요`

export const FACTS_UNREAD = '서버 정보는 읽지 못했어요'

export const HOST_KEY_ASK = '처음 연결하는 서버예요. 아래 지문이 서버의 것이 맞는지 확인해 주세요'
export const HOST_KEY_ASK_OTHER_TYPE =
  'known_hosts에는 이 서버의 다른 종류 키만 있어요. 아래 지문이 서버의 것이 맞는지 확인해 주세요'
export const HOST_KEY_PASSED = {
  app: '전에 신뢰한 지문과 같아요',
  known_hosts: 'known_hosts에 있는 지문과 같아요',
  user: '확인해 주신 지문과 같아요'
}

// 로그인

export const SECRET_ASK = { password: '비밀번호를 넣어 주세요', passphrase: '키 암호를 넣어 주세요' }
export const SECRET_WRONG = { password: '비밀번호를 넣어 주세요', passphrase: '키 암호가 맞지 않아요' }
export const STORED_PASSPHRASE_WRONG = '저장한 키 암호가 맞지 않아요. 다시 넣어 주세요'
export const LOGIN_IN_BROWSER = '브라우저에서 로그인해 주세요'
export const KEY_CHANGED = '키 파일이 추가할 때와 달라졌어요'
export const UNLOCKING = '키 암호를 확인하는 중이에요'
export const UNKNOWN_LOGIN_LINK: Text = {
  detail: '서버가 브라우저 확인을 요청했는데 주소를 알아볼 수 없어요',
  hints: [],
  todo: ['터미널에서 한 번 연결해 주세요']
}
/** 네트워크가 돌아왔지만 곧바로 또 바뀐 것이라 잠깐 뒤에 확인한다 */
export const RECONNECTED = { detail: '네트워크가 방금 다시 연결돼서 잠시 뒤에 확인해요', hints: [] as string[] }

/** 붙어 있다가 짧은 사이에 거듭 끊겼다 */
export const DROPPED_TWICE = { detail: '짧은 사이에 두 번 끊겼어요', hints: ['네트워크가 불안정하거나 서버가 다시 시작하는 중일 수 있어요'] }

/** Tailscale로 가는 주소인데 이 컴퓨터의 Tailscale이 꺼져 있다. 이름도 찾기 전에 끝낸다 */
export const TAILSCALE_OFF = { detail: 'Tailscale이 꺼져 있어요', todo: ['Tailscale을 켜고 다시 확인해 주세요'] }

export const OFFLINE = { detail: '이 컴퓨터가 네트워크에 연결돼 있지 않아요', hints: [] as string[] }
export const DROPPED = {
  detail: '연결되자마자 서버가 끊어요',
  hints: ['서버의 SSH 설정이나 로그인할 때 도는 스크립트가 연결을 끊고 있을 수 있어요'],
  todo: ['서버의 SSH 로그를 확인해 주세요']
}
export const CHANGED_DURING_FACTS = '서버 정보를 읽는 동안 서버의 지문이 달라져서 연결을 막았어요'
export const CHANGED_DURING_LOGIN = '로그인하는 동안 서버의 지문이 달라져서 연결을 막았어요'

/** 서버가 아무것도 받지 않고 들여보냈다. 고른 것이 맞는지는 모른다 */
export const NOT_CHECKED = {
  password: '서버가 키나 비밀번호 없이 받아줬어요. 비밀번호가 맞는지는 확인하지 않았어요',
  key: '서버가 키나 비밀번호 없이 받아줬어요. 고른 키가 맞는지는 확인하지 않았어요'
}

export const LOGGED_IN = {
  plain: '로그인했어요',
  tailscale: '로그인했어요 · Tailscale SSH',
  nothing: '로그인했어요 · 서버가 키나 비밀번호 없이 받아줬어요'
}

export interface LoginTarget {
  /** 고른 방식 */
  kind: 'key' | 'key-path' | 'agent' | 'password' | 'tailscale-ssh'
  seconds: number
  /** 있으면 안내에 넣는다 */
  user?: string
}

interface Text {
  detail: string
  /** 흔한 원인 */
  hints: string[]
  /** 할 일 */
  todo?: string[]
  fix?: 'user' | 'port' | 'method'
}

const USER_HINT = '사용자 이름이 맞는지 (OCI의 Ubuntu는 ubuntu, Oracle Linux는 opc)'
const AUTHORIZED = '서버의 ~/.ssh/authorized_keys에 이 키의 공개 키가 있는지'

/** 서버가 받는 방식을 화면 말로 한 줄에. 내 키나 비밀번호가 된다는 말로 읽히지 않게 */
function others(methods: string[]): string[] {
  const names = [
    ...(methods.includes('publickey') ? ['키 파일', 'ssh-agent'] : []),
    ...(methods.includes('password') || methods.includes('keyboard-interactive') ? ['비밀번호'] : [])
  ]
  return names.length > 0 ? [`이 서버가 받는 로그인 방식: ${names.join(', ')}`] : []
}

/** Tailscale SSH가 안내를 보내고 실패 답 없이 끊음 */
export const tailscaleRefused = (user: string): Text => ({
  detail: 'Tailscale SSH가 로그인을 받아 주지 않았어요',
  hints: [],
  todo: [`사용자 이름이 이 서버에 있는지 확인해 주세요 (지금 ${user})`, 'Tailscale 관리 화면의 SSH 규칙에서 이 사용자를 허용했는지 확인해 주세요']
})

export const checkUser = (user: string): string => `사용자 이름이 맞는지 확인해 주세요 (지금 ${user})`

function denied(kind: LoginTarget['kind'], user?: string): Text {
  switch (kind) {
    case 'password':
      return {
        detail: '비밀번호나 사용자 이름이 맞지 않아요',
        hints: [USER_HINT, `여러 번 틀리면 서버가 이 ${computerName(platform().os)}를 막을 수 있어요 (fail2ban 등)`]
      }
    case 'agent':
      return {
        detail: '서버가 ssh-agent의 키를 받아주지 않았어요',
        hints: [USER_HINT, 'ssh-add -l에 이 서버의 키가 보이는지', AUTHORIZED]
      }
    case 'tailscale-ssh':
      return {
        detail: 'Tailscale SSH로 로그인하지 못했어요',
        hints: [...(user ? [`사용자 이름이 이 서버에 있는지 (지금 ${user})`] : []), '서버에서 tailscale set --ssh를 실행했는지', 'tailnet ACL의 ssh 규칙이 이 사용자를 허용하는지']
      }
    default:
      return { detail: '서버가 이 키를 받아주지 않았어요', hints: [USER_HINT, AUTHORIZED] }
  }
}

/** code는 login.ts의 LoginResult */
export function loginFailure(code: string, methods: string[], { kind, seconds, user }: LoginTarget): Text {
  switch (code) {
    case 'denied':
      return { ...denied(kind, user), fix: 'user' }
    case 'not-accepted': {
      if (kind === 'tailscale-ssh') return { detail: '이 서버에서 Tailscale SSH가 켜져 있지 않아요', hints: denied(kind).hints, todo: others(methods), fix: 'method' }
      const what = kind === 'password' ? '비밀번호' : '키'
      const hints = others(methods)
      return {
        detail: `이 서버는 ${what} 로그인을 받지 않아요`,
        fix: 'method',
        hints: [],
        todo: hints.length > 0 ? hints : ['서버의 SSH 설정(sshd_config)에서 허용한 로그인 방식을 확인해 주세요']
      }
    }
    case 'partial':
      return { detail: '이 서버는 로그인을 두 번 확인해요. 추가 인증은 아직 지원하지 않아요', hints: [] }
    case 'password-change':
      return {
        detail: '서버가 비밀번호를 바꾸라고 해요. 앱에서 바꾸는 것은 아직 지원하지 않아요',
        hints: [],
        todo: ['터미널에서 한 번 접속해 비밀번호를 바꾼 뒤 다시 해 주세요']
      }
    case 'keyboard-extra':
      return { detail: '서버가 비밀번호 말고 다른 것도 물어봐요. 2단계 인증은 아직 지원하지 않아요', hints: [] }
    case 'password-cut':
      return {
        detail: '비밀번호를 보낸 뒤 서버가 연결을 끊었어요. 비밀번호가 틀렸을 수 있어요',
        hints: [USER_HINT, `여러 번 틀리면 서버가 이 ${computerName(platform().os)}를 막을 수 있어요 (fail2ban 등)`],
        fix: 'user'
      }
    case 'too-many':
      return {
        detail: '로그인을 너무 여러 번 시도했다며 서버가 연결을 끊었어요',
        hints: ['ssh-agent에 키가 많으면 서버가 끊을 수 있어요 (ssh-add -l로 개수 확인)'],
        todo: ['이 서버는 키 파일을 골라 주세요']
      }
    case 'rsa-sha1':
      return { detail: '이 서버는 RSA 키를 오래된 SHA-1 방식으로만 받아요', hints: [], todo: ['ED25519 키를 써 주세요'] }
    case 'timeout':
      return { detail: `${seconds}초 안에 로그인이 끝나지 않았어요`, hints: ['서버가 바쁘지 않은지'] }
    case 'untrusted':
      return { detail: '서버를 확인하지 못해 로그인 정보를 보내지 않았어요', hints: [], todo: ['처음부터 다시 확인해 주세요'] }
    default:
      return { detail: '로그인하는 동안 서버가 연결을 끊었어요', hints: [], todo: [LATER] }
  }
}

const APPROVE = '[다시 확인]을 누르고 승인 창에서 허용하면 연결돼요'

export const AGENT_FAILURE = {
  missing: (os: Os): Text => ({
    detail: 'ssh-agent를 찾지 못했어요',
    fix: 'method',
    hints: [
      os === 'windows'
        ? 'OpenSSH Authentication Agent 서비스를 켰는지 (기본은 꺼짐)'
        : '터미널에서 ssh-add -l이 되는지'
    ]
  }),
  empty: { detail: 'ssh-agent에 등록된 키가 없어요', hints: [], todo: ['ssh-add로 키를 넣어 주세요 (ssh-add -l로 확인)'], fix: 'method' as const },
  silent: { detail: 'ssh-agent가 응답하지 않아요', hints: ['ssh-add -l이 되는지'] },
  refused: { detail: 'ssh-agent가 서명하지 않았어요', hints: [], todo: [APPROVE] },
  /** 저절로 하는 연결이 서명을 더 부탁하지 않기로 함. 화면에는 "입력 필요"로만 간다 */
  held: { detail: 'ssh-agent의 승인 창이 되풀이되지 않게 저절로 연결하지 않았어요', hints: [], todo: ['[다시 확인]을 눌러 주세요'] }
}

export type AgentProblem = 'missing' | 'unsafe' | 'silent' | 'empty' | 'refused'

/** 서버에 따로 정한 agent의 실패. 기본 agent로 대신하지 않는다. 경로로 1Password인 것을 알면 그 말로 한다 */
export function customAgentFailure(problem: AgentProblem, path: string): Text {
  const onePassword = isOnePassword(path)
  const name = onePassword ? '1Password의 SSH agent' : '적어 둔 ssh-agent'
  const where = onePassword ? '' : ` · ${shown(path)}`
  const turnOn = '1Password 설정의 개발자 메뉴에서 SSH agent를 켜 주세요'
  switch (problem) {
    case 'missing':
      return onePassword
        ? { detail: `${name}에 연결하지 못했어요`, hints: [], todo: [turnOn], fix: 'method' }
        : { detail: `${name}의 소켓이 없어요${where}`, hints: ['그 agent를 쓰는 앱이 켜져 있는지'], fix: 'method' }
    case 'unsafe':
      return { detail: `${name}의 경로는 쓸 수 없어요 · ${shown(path)}`, hints: ['내 소켓(Windows는 \\\\.\\pipe\\ 이름)만 써요'], fix: 'method' }
    case 'silent':
      return onePassword
        ? { detail: `${name}에 연결하지 못했어요`, hints: [], todo: [turnOn] }
        : { detail: `${name}가 응답하지 않아요${where}`, hints: [] }
    case 'empty':
      return { detail: `${name}에 등록된 키가 없어요${where}`, hints: [], fix: 'method' }
    case 'refused':
      return { detail: `${name}가 서명하지 않았어요${where}`, hints: [], todo: [APPROVE] }
  }
}

export const agentKeyMissing = (path: string): Text => ({ detail: `agent에 이 키가 없어요 · ${shown(path)}`, hints: [], fix: 'method' })

export const UNKNOWN_KEY: Text = { detail: '키 목록에 없는 키예요', hints: [], todo: ['키를 다시 골라 주세요'] }
