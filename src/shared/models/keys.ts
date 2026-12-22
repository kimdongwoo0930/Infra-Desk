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
  mode: string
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
