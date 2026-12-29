// 줄을 적어 두는 모양으로 바꾸고, 적어 둔 것에서 줄의 값을 되살린다. 방향을 모른다
import type { Skipped, Transfer } from '../../../../shared/models/transfer'
import type { Bound } from '../../files/bound'
import type { Work } from '../work'
import { Ledger, type LedgerState } from './ledger'

/** 디스크에 적는 줄. 계획(work.plan)은 따로 적는다 */
export interface SavedLine {
  id: number
  serverId: string
  address: string
  bound?: string
  fingerprint?: string
  name: string
  isFolder: boolean
  direction: Transfer['direction']
  folder?: string
  skipped?: Skipped
  files: number
  filesDone: number
  bytes: number
  bytesDone: number
  grown: [number, number][]
  ledger: LedgerState
  /** 관리자 권한으로 옮기던 줄. 비밀번호나 기억한다는 것은 적지 않는다 */
  admin?: true
  /** 못 옮긴 파일의 첫 까닭과 앞의 몇 자리 */
  reason?: string
  failures?: string[]
}

/** 적어 둔 까닭이 없거나 읽지 못했을 때 */
export const UNKNOWN_REASON = '까닭을 알 수 없어요'

interface Kept {
  firstReason?: string
  admin?: true
  shown: Transfer
  server: { id: string }
  bound: Bound
  fingerprint?: string
  ledger: Ledger
  counted: Map<number, number>
  grown: Map<number, number>
}

export function savedLine({ shown, server, bound, fingerprint, ledger, counted, grown, firstReason, admin }: Kept): SavedLine {
  const state = ledger.save()
  // 도는 것은 다시 할 것이 되므로, 막대는 이어 붙일 데까지만
  let bytesDone = shown.bytesDone
  for (const index of state.redo) bytesDone += (ledger.partials.get(index)?.mark ?? 0) - (counted.get(index) ?? 0)
  return {
    id: shown.id,
    serverId: server.id,
    address: bound.address,
    ...(bound.fingerprint !== undefined && { bound: bound.fingerprint }),
    ...(fingerprint !== undefined && { fingerprint }),
    name: shown.name,
    isFolder: shown.isFolder,
    direction: shown.direction,
    ...(shown.folder !== undefined && { folder: shown.folder }),
    ...(shown.skipped && { skipped: shown.skipped }),
    files: shown.files,
    filesDone: shown.filesDone,
    bytes: shown.bytes,
    bytesDone,
    grown: [...grown],
    ledger: state,
    ...(admin && { admin }),
    ...(state.failed.length && firstReason !== undefined && { reason: firstReason }),
    ...(state.failed.length && shown.failures && { failures: shown.failures })
  }
}

export function restoredLine(saved: SavedLine, work: Work) {
  const ledger = Ledger.load(work.sizes.length, saved.ledger)
  const shown: Transfer = {
    id: saved.id,
    serverId: saved.serverId,
    direction: saved.direction,
    name: saved.name,
    isFolder: saved.isFolder,
    files: saved.files,
    filesDone: saved.filesDone,
    bytes: saved.bytes,
    bytesDone: saved.bytesDone,
    state: 'paused',
    // 적어 둔 것만으로는 root가 쓰지 않는다. 창을 거친다
    ...(saved.admin && { admin: true as const, needsPassword: true as const }),
    ...(ledger.failed.size && { before: { failed: ledger.failed.size, reason: saved.reason ?? UNKNOWN_REASON } }),
    ...(ledger.failed.size && saved.failures?.length && { failures: saved.failures }),
    ...(saved.skipped && { skipped: saved.skipped }),
    ...(saved.folder !== undefined && { folder: saved.folder })
  }
  return {
    shown,
    bound: { address: saved.address, fingerprint: saved.bound } satisfies Bound,
    fingerprint: saved.fingerprint,
    ledger,
    counted: new Map([...ledger.partials].map(([index, partial]) => [index, partial.mark])),
    grown: new Map(saved.grown),
    failed: ledger.failed.size,
    ...(saved.admin && { admin: true as const, restored: true as const }),
    ...(saved.reason !== undefined && { firstReason: saved.reason })
  }
}
