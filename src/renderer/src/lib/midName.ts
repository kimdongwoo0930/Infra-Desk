// 컨테이너·스택의 이름. compose의 이름은 뒤(-api-1, -db-1)만 달라서 뒤가 아니라 가운데를 줄인다
import { revealed } from '../../../shared/rules/text'
import { dialogNameMaxChars, noticeNameMaxChars } from '../config/notices'

export function midName(name: string, max: number): string {
  // 글자 하나를 반으로 자르지 않게 글자 단위로
  const chars = Array.from(name)
  if (chars.length <= max) return name
  const head = Math.floor((max - 1) / 2)
  return `${chars.slice(0, head).join('')}…${chars.slice(head + 1 - max).join('')}`
}

/** 알림과 탭 이름 */
export const noticeName = (name: string): string => midName(revealed(name), noticeNameMaxChars)

/** 확인 창. 다 보여 주고 아주 긴 것만 줄인다 */
export const dialogName = (name: string): string => midName(revealed(name), dialogNameMaxChars)
