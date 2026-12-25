import type { Result } from './result'

export interface SshKey {
  id: string
  name: string
  path: string
  type: string // 'ED25519', 'RSA 4096'
  fingerprint: string
  passphrase: 'none' | 'session' | 'keychain'
}

export interface KeyInspection {
  path: string
  format: 'openssh' | 'pem' | 'ppk'
  type: string
  /** 암호를 풀기 전에는 알 수 없는 형식이면 빈 글 */
  fingerprint: string
  /** '600' 같은 권한. 권한을 확인하지 않는 OS(Windows)에서는 null */
  mode: string | null
  tooOpen: boolean
  encrypted: boolean
  inDownloads: boolean
  /** 심볼릭 링크. 따라가서 다른 파일을 바꾸지 않게 고치기와 옮기기를 하지 않는다 */
  link: boolean
}

export interface KeyInput {
  path: string
  name: string
  passphrase?: string
  savePassphrase: boolean
  fixMode: boolean
  moveToSsh: boolean
}

/** 목록에서 빼기. 쓰는 서버가 있으면 그 이름들과 함께 거절한다 */
export type KeyRemoveResult = Result<void> | { ok: false; code: 'key-in-use'; message: string; servers: string[] }
