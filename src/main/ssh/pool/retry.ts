// 응답 없는 서버를 다시 확인하기까지의 시간
import { retryStepsMin } from '../../../shared/config/settings'
import { minuteMs } from '../../../shared/config/time'

/** attempt는 저절로 다시 해 본 횟수(0부터). maxMin은 설정의 "응답 없는 서버 다시 확인" */
export const retryDelayMs = (attempt: number, maxMin: number): number =>
  Math.min(retryStepsMin[Math.min(attempt, retryStepsMin.length - 1)]!, maxMin) * minuteMs
