// 시간은 epoch ms, 크기는 바이트, 비율은 0~100 숫자
export type ServerSource = 'manual' | 'ssh-config' | 'tailscale' // 나중에 'oci' | 'aws'

// 비밀값은 화면 → main 한 방향으로만 간다. 돌려주는 타입에는 "저장돼 있는지"만 있다
export type ServerAuth =
  | { kind: 'key'; keyId: string }
  /** identityAgent는 1Password 등. publicKey가 있으면 agent의 키 중 그 공개키 파일의 키 하나만 쓴다 */
  | { kind: 'agent'; identityAgent?: string; publicKey?: string }
  | { kind: 'password'; saved: boolean }
  | { kind: 'tailscale-ssh' }

export interface HostKey {
  type: string
  fingerprint: string
}

export interface Server {
  id: string
  name: string
  groupId: string
  order: number
  host: string
  port: number
  user: string
  auth: ServerAuth
  source: ServerSource // 어디서 추가했나
  viaTailscale: boolean // Tailscale로 연결하나 (추가한 방법과 다를 수 있음)
  hostKey?: HostKey & { trustedAt: number }
  /** 주소를 바꿔 hostKey를 지웠을 때 마지막으로 신뢰한 것. 비교해 말하는 데만 쓰고 이것으로 신뢰하지 않는다 */
  previousKey?: HostKey
}

export interface ServerGroup {
  id: string
  name: string
  order: number
  isDefault: boolean
  collapsed: boolean
}

/** 가져온 서버의 키는 아직 keyId가 없어서 경로로 보낸다. 저장할 때 같은 경로의 키를 찾거나 키 목록에 넣는다 */
export type DraftAuth = ServerAuth | { kind: 'key-path'; path: string }

export interface ServerDraft {
  name: string
  groupId: string
  host: string
  port: number
  user: string
  auth: DraftAuth
  source: ServerSource
  password?: string // 보낼 때만 있음
}
