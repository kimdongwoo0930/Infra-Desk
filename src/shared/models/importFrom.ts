// ssh config와 Tailscale에서 읽어 화면에 넘기는 모양

export type ImportAuth =
  /** path는 `~/…`나 절대 경로. 못 쓰는 값이면 적힌 글 그대로 (keyMissing) */
  | { kind: 'key'; path: string }
  /** identityAgent가 없으면 이 PC의 기본 agent. publicKey는 agent에서 고를 키의 공개키 파일 */
  | { kind: 'agent'; identityAgent?: string; publicKey?: string }
  | { kind: 'password' }

/** 추가할 수 없는 이유 */
export interface Blocked {
  reason: 'jump' | 'not-a-server' | 'invalid'
  message: string
}

export interface ImportHost {
  alias: string
  host: string
  port: number
  user: string
  auth: ImportAuth
  /** 적힌 키 파일(공개키 포함)이 없다 */
  keyMissing: boolean
  /** config에 User가 없어서 이 컴퓨터의 사용자 이름을 넣었다 */
  localUser?: boolean
  /** 키 파일을 다른 사용자도 읽을 수 있다. command는 터미널에 칠 것 (앱이 실행하지 않는다) */
  openKey?: { command?: string }
  blocked?: Blocked
}

/** 읽지 않고 넘어간 Include 파일 */
export interface UnreadFile {
  path: string
  reason: FileProblem
  message: string
}

/** denied: 권한이 없음 / unsafe: 다른 사용자가 고칠 수 있음 / not-file: 보통 파일이 아님 / too-large: 크기나 수의 상한 */
export type FileProblem = 'denied' | 'unsafe' | 'not-file' | 'too-large' | 'unreadable' | 'network'

export interface SshConfigList {
  hosts: ImportHost[]
  /** 따지지 않아서 건너뛴 Match 블록의 조건 이름 (예: 'exec'). 있으면 화면에서 한 줄로 알린다 */
  skippedMatches: string[]
  unread: UnreadFile[]
  /** unread에 담지 않고 센 것 */
  unreadMore: number
  /** 이름이 너무 많아서 뒤를 뺐다 */
  truncated: boolean
  /** 쓰지 못하고 버린 줄과 이름의 수 */
  droppedLines: number
  /** 시간이 너무 걸려 뒤는 읽지 못했다 */
  timedOut: boolean
}

export interface TailscaleImportDevice {
  /** MagicDNS 이름의 첫 마디. 겹치거나 남이 나눠 준 기기면 전체. 없으면 컴퓨터 이름 */
  name: string
  /** 100.64.0.0/10의 IPv4. 화면은 기기를 이것으로 구분한다 */
  ip: string
  /** Tailscale의 StableNodeID. 없거나 정한 글자가 아니면 빈 값 */
  id: string
  /** MagicDNS 전체 이름. 없으면 빈 값 */
  dns: string
  /** 내 tailnet의 것인지, 남이 나눠 준 것인지. 전체 이름이 없으면 모른다 */
  owner: 'mine' | 'shared' | 'unknown'
  /** 이 기기로 가는 주소들(IP, MagicDNS 전체 이름, 내 tailnet의 것이면 짧은 이름). "이미 추가됨"을 본다 */
  addresses: string[]
  /** Linux, macOS, Windows, iOS, Android, tvOS. 모르는 것은 온 글 그대로 */
  os: string
  online: boolean
  /** 꺼진 기기를 마지막으로 본 때. 모르면 없다 */
  lastSeenAt?: number
  /** Tailscale SSH가 켜져 있다 */
  ssh: boolean
  /** 휴대폰·태블릿·TV */
  mobile: boolean
  /** 추가할 수 없는 이유. 없으면 고를 수 있다. "이미 추가됨"은 화면이 정한다 */
  blocked?: { reason: 'this-device' | 'mobile' | 'windows'; message: string }
}

export type TailscaleList =
  /** suggestedUser는 사용자 칸에 먼저 채울 값 (이 컴퓨터의 사용자 이름) */
  | { state: 'on'; tailnet: string; suggestedUser: string; devices: TailscaleImportDevice[] }
  | { state: 'off' }
  /** approval: 로그인은 했고 관리자의 승인을 기다린다 */
  | { state: 'logged-out'; approval: boolean }
  | { state: 'not-installed' }
  | { state: 'unreadable' }

/** Tailscale을 여는 길. app: 설치된 앱을 연다, command: 열 앱이 없어 명령을 알려준다, none: 설치되지 않았다 */
export type TailscaleOpener = { kind: 'app' | 'none' } | { kind: 'command'; command: string }
