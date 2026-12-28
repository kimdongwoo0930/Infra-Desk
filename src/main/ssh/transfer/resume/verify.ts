// 이어 붙이기 전의 확인. 앞부분이 같다고 확인된 것만 이어 붙인다. 확인하지 못하면 처음부터. 방향을 모른다
import type { Stamp } from '../../../../shared/rules/changed'
import type { Ask, Partial } from './ledger'

export interface Check {
  partial: Partial
  /** 보낼 쪽의 지금 크기와 때 */
  source: Stamp
  /** 이보다 적게 옮긴 것은 이어 붙이지 않는다. 다 옮긴 것은 크기와 상관없이 본다 */
  min: number
  /** 임시 파일을 연 손잡이로 확인하고 watermark 앞의 내용을 견준다 */
  temp(): Promise<boolean>
  /** 앞부분 전체의 해시가 양쪽에서 같은지 */
  prefix(): Promise<boolean>
}

export type Verdict = { do: 'resume' } | { do: 'restart' } | { do: 'ask'; ask: Ask }

export const sameStamp = (a: Stamp, b: Stamp): boolean => a.size === b.size && a.modifiedAt === b.modifiedAt

export async function verify({ partial, source, min, temp, prefix }: Check): Promise<Verdict> {
  const same = sameStamp(partial, source)
  const worth = partial.temp !== '' && partial.mark > 0 && (partial.mark >= min || partial.mark === partial.size)
  // 달라졌어도 줄지 않았고 앞부분이 같으면 이어 간다. 결과는 부르는 쪽이 지금 연 파일의 크기까지 옮긴 것(로그는 그때까지)
  if (worth && source.size >= partial.size && (await temp()) && (await prefix())) return { do: 'resume' }
  return same ? { do: 'restart' } : { do: 'ask', ask: { kind: 'source', seen: { size: source.size, modifiedAt: source.modifiedAt } } }
}

/** 받는 쪽의 그 이름이 우리가 넣은 것인지: 크기와 수정한 때(초까지)가 보낸 것과 같다. 때를 모르면 아니다 */
export const looksSent = (there: Stamp, sent: Stamp): boolean =>
  sent.modifiedAt > 0 && there.size === sent.size && Math.floor(there.modifiedAt / 1000) === Math.floor(sent.modifiedAt / 1000)
