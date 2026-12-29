// 맥이 원격 로그인에 주지 않는 폴더를 여는 방법의 창
import { CANCEL, choose } from '../editor/ask'

/** 비밀번호로는 풀리지 않는다. 그 맥에서 켜야 한다 */
export const showMacHow = (): void =>
  void choose({
    title: '여는 방법',
    body: '그 맥의 시스템 설정 → 일반 → 공유 → 원격 로그인 ⓘ → "원격 사용자의 전체 디스크 접근 허용"을 켜 주세요',
    choices: [{ ...CANCEL, label: '닫기' }]
  })
