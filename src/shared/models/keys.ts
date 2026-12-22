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
  type: string
  fingerprint: string
  mode: string
  tooOpen: boolean
  encrypted: boolean
  inDownloads: boolean
}

export interface KeyInput {
  path: string
  name: string
  passphrase?: string
  savePassphrase: boolean
  fixMode: boolean
  moveToSsh: boolean
}
