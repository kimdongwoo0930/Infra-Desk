// 지문 확인 창의 "같은 키" 한 줄
import { namesText } from '../../lib/names'

export const sameKeyNote = (names: string[]): string => `같은 키의 서버가 있어요: ${namesText(names)}. 다른 서버라면 신뢰하지 마세요`
