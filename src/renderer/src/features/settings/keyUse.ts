// 키를 쓰는 서버. 쓰는 곳이 있으면 목록에서 뺄 수 없다
import { namesText } from '../../lib/names'

/** '테스트서버 외 1대가 …'. 한 대면 조사를 맞추지 않아도 되게 "서버가"를 붙인다 */
export const usedText = (names: string[]): string =>
  `${namesText(names)}${names.length > 1 || names[0]?.endsWith('서버') ? '' : ' 서버'}가 쓰고 있어요`
