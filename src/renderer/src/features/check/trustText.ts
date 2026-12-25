// 지문을 묻는 상자의 첫 줄과 "같은 키" 한 줄. React를 가져오지 않는다 (시험에서 바로 부른다)
import type { ConnectionCheck } from '../../../../shared/models'

export const DIFFERENT_NOTE = '주소가 맞는지 봐 주세요. 같은 서버라면 신뢰하지 마세요'

export function trustText({ sameAsBefore, sameKey }: ConnectionCheck, message: string | undefined): { first: string; different: boolean; sameKey?: string[] } {
  if (sameAsBefore === undefined) return { first: message ?? '', different: false, sameKey }
  // 같은 지문이면 같은 키의 다른 서버를 말하지 않는다. "다른 서버라면"이 어긋난다
  return sameAsBefore
    ? { first: '전에 신뢰한 지문과 같아요', different: false, sameKey: undefined }
    : { first: '전에 신뢰한 지문과 달라요', different: true, sameKey }
}
