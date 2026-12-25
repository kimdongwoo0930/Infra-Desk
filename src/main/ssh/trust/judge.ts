// 받은 호스트 키를 믿을지 정한다. 순서: 앱이 신뢰한 지문 → known_hosts → 사용자에게 묻기
// 연결이나 화면과 떨어진 순수 함수다. 애매하면 통과가 아니라 막는다
import type { BlockReason } from '../../../shared/models/check'
import type { HostKey } from '../../../shared/models/server'
import { describeHostKey, fingerprintOf, isFingerprint, isRequested, keyNameOf, type ServerKey } from './hostKey'
import type { KnownEntry } from './knownHosts'

export type KnownVerdict =
  | { verdict: 'same' | 'revoked' | 'none' | 'other-type' }
  /** other는 known_hosts에 있던 키. 같은 종류가 있으면 그것 */
  | { verdict: 'different'; other: Buffer }

export function compareKnown(key: Pick<ServerKey, 'name' | 'blob'>, known: KnownEntry[]): KnownVerdict {
  if (known.some((e) => e.revoked && e.blob.equals(key.blob))) return { verdict: 'revoked' }
  const listed = known.filter((e) => !e.revoked)
  if (listed.some((e) => e.blob.equals(key.blob))) return { verdict: 'same' }
  // 아는 종류를 먼저 달라고 하므로, 다른 종류가 온 것도 바뀐 것이다.
  // 우리가 달라고 하지 않는 종류만 적혀 있을 때는 서버가 그 키를 줄 수 없었으니 묻는다
  const other = listed.find((e) => e.name === key.name) ?? listed.find((e) => isRequested(e.name))
  if (other) return { verdict: 'different', other: other.blob }
  return { verdict: listed.length > 0 ? 'other-type' : 'none' }
}

/** 어디서 신뢰했는지 */
export type TrustSource = 'app' | 'known_hosts' | 'user'

/** 앱에 저장한 지문. trustedAt은 known_hosts에서 온 것에는 없다 */
export type TrustedKey = HostKey & {
  trustedAt?: number
  /** 자기 것이 아니라 같은 주소의 다른 서버에서 빌려 온 지문이면 그 서버의 이름 */
  server?: string
}

export type { BlockReason }

export type Judgment =
  | { action: 'pass'; source: TrustSource }
  | { action: 'ask'; otherTypeKnown: boolean }
  | {
      action: 'block'
      reason: BlockReason
      /** 무엇과 달랐는지 */
      trusted?: TrustedKey
      /** 지문이 다른 저장된 서버들 */
      servers?: string[]
      /** 다른 것이 모두 빌려 온 지문이고 그 형식이 깨졌다 */
      broken?: true
    }

export interface Evidence {
  /** 앱이 신뢰한 지문. 있으면 이것과만 비교한다. 여럿이면 모두 같아야 통과다 */
  trusted?: TrustedKey | TrustedKey[]
  known: KnownEntry[]
  /** 방금 사용자에게 보여주고 신뢰를 받은 지문 */
  confirmed?: HostKey
  /** 바뀐 키를 보고도 신뢰하기로 한 지문. 앱과 known_hosts의 옛 키 대신 이것만 통과한다 */
  replacing?: HostKey
}

export function judge(key: ServerKey, { trusted, known, confirmed, replacing }: Evidence): Judgment {
  // 사용자가 본 것과 다르면 다른 근거가 있어도 통과시키지 않는다
  if (confirmed && confirmed.fingerprint !== key.fingerprint) {
    return { action: 'block', reason: 'changed-while-trusting', trusted: { ...confirmed } }
  }
  // 취소한 키는 앱이 전에 신뢰했어도 막는다
  if (known.some((e) => e.revoked && e.blob.equals(key.blob))) return { action: 'block', reason: 'revoked' }
  if (replacing) {
    return replacing.fingerprint === key.fingerprint
      ? { action: 'pass', source: 'user' }
      : { action: 'block', reason: 'changed-while-trusting', trusted: { ...replacing } }
  }
  const stored = [trusted ?? []].flat()
  if (stored.length > 0) {
    const differing = stored.filter((t) => t.fingerprint !== key.fingerprint)
    const [first] = differing
    if (!first) return { action: 'pass', source: 'app' }
    // 빌려 온 깨진 지문은 "다름"으로 본다. 그래야 이 서버에서 새로 신뢰할 수 있다
    if (!first.server && !isFingerprint(first.fingerprint)) return { action: 'block', reason: 'stored-broken' }
    const { server: _server, ...shown } = first
    const servers = differing.flatMap((t) => t.server ?? [])
    const broken = differing.every((t) => !isFingerprint(t.fingerprint))
    return { action: 'block', reason: 'changed-app', trusted: shown, ...(servers.length > 0 && { servers }), ...(broken && { broken }) }
  }
  const result = compareKnown(key, known)
  switch (result.verdict) {
    case 'revoked':
      return { action: 'block', reason: 'revoked' }
    case 'same':
      return { action: 'pass', source: 'known_hosts' }
    case 'different':
      return {
        action: 'block',
        reason: 'changed-known',
        trusted: { type: describeHostKey(result.other)?.type ?? keyNameOf(result.other), fingerprint: fingerprintOf(result.other) }
      }
    case 'none':
    case 'other-type':
      return confirmed
        ? { action: 'pass', source: 'user' }
        : { action: 'ask', otherTypeKnown: result.verdict === 'other-type' }
  }
}
