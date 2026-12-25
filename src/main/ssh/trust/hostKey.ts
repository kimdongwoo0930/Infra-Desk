// 서버가 준 공개 키에서 종류와 지문을 만든다. 지문은 ssh-keygen -lf와 같은 값이다
import { createHash } from 'node:crypto'
import type { HostKey } from '../../../shared/models/server'

export interface ServerKey extends HostKey {
  /** 키 덩어리에 적힌 이름 (ssh-ed25519, ssh-rsa …) */
  name: string
  blob: Buffer
}

/** 받는 호스트 키 방식. SHA-1을 쓰는 ssh-rsa와 ssh-dss는 없다 */
const ALGORITHMS = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256'
] as const

export type HostKeyAlgorithm = (typeof ALGORITHMS)[number]

const nameFor = (algorithm: HostKeyAlgorithm): string => (algorithm.startsWith('rsa-') ? 'ssh-rsa' : algorithm)

/** 우리가 서버에 달라고 하는 종류의 키인지 (ssh-dss 같은 것은 아님) */
export const isRequested = (keyName: string): boolean => ALGORITHMS.some((a) => nameFor(a) === keyName)

/** 이보다 짧은 RSA 호스트 키는 받지 않는다 */
const MIN_RSA_BITS = 1024

/** SSH 형식의 문자열(길이 4바이트 + 내용)들. 모자라면 undefined */
function fields(blob: Buffer, count: number): Buffer[] | undefined {
  const found: Buffer[] = []
  let at = 0
  while (found.length < count) {
    if (at + 4 > blob.length) return undefined
    const end = at + 4 + blob.readUInt32BE(at)
    if (end > blob.length) return undefined
    found.push(blob.subarray(at + 4, end))
    at = end
  }
  return found
}

export const keyNameOf = (blob: Buffer): string => fields(blob, 1)?.[0]!.toString('latin1') ?? ''

export const fingerprintOf = (blob: Buffer): string =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`

export const isFingerprint = (text: string): boolean => /^SHA256:[A-Za-z0-9+/]{43}$/.test(text)

/** 화면에 적는 종류. 모르는 종류거나 깨진 키면 undefined */
function labelOf(blob: Buffer): string | undefined {
  const name = keyNameOf(blob)
  if (name === 'ssh-ed25519') return fields(blob, 2) && 'ED25519'
  const curve = /^ecdsa-sha2-nistp(256|384|521)$/.exec(name)?.[1]
  if (curve) return fields(blob, 3) && `ECDSA P-${curve}`
  if (name !== 'ssh-rsa') return undefined
  // 이름, 지수, 나머지(modulus). 앞의 0바이트는 부호 자리라 길이에 넣지 않는다
  const modulus = fields(blob, 3)?.[2]
  const start = modulus?.findIndex((byte) => byte !== 0) ?? -1
  if (!modulus || start < 0) return undefined
  const bits = (modulus.length - start - 1) * 8 + modulus[start]!.toString(2).length
  return bits < MIN_RSA_BITS ? undefined : `RSA ${bits}`
}

export function describeHostKey(blob: Buffer): ServerKey | undefined {
  const type = labelOf(blob)
  return type ? { name: keyNameOf(blob), type, fingerprint: fingerprintOf(blob), blob: Buffer.from(blob) } : undefined
}

/** 저장한 지문의 화면 종류를 키 이름으로 되돌린다 */
export function keyNameOfLabel(label: string): string {
  if (label === 'ED25519') return 'ssh-ed25519'
  if (label.startsWith('RSA')) return 'ssh-rsa'
  const curve = /^ECDSA P-(\d+)$/.exec(label)?.[1]
  return curve ? `ecdsa-sha2-nistp${curve}` : ''
}

/** 서버에 달라고 할 순서. 이미 아는 종류를 앞에 둔다(OpenSSH와 같음) */
export function algorithmsFor(knownNames: string[]): HostKeyAlgorithm[] {
  const known = (algorithm: HostKeyAlgorithm): boolean => knownNames.includes(nameFor(algorithm))
  return [...ALGORITHMS.filter(known), ...ALGORITHMS.filter((a) => !known(a))]
}
