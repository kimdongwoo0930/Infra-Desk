// 그래프와 사용률 막대
import { minuteMs } from '../../../shared/config/time'

/** 작은 그래프의 좌표 크기. 화면에서는 카드 폭에 맞춰 늘어난다 */
export const sparklineViewWidth = 200
export const sparklineViewHeight = 40
/** 기록이 짧아도 그래프의 가로가 나타내는 최소 시간(ms) */
export const graphMinSpanMs = 10 * minuteMs
/** 사용률이 이 값(%) 이상이면 막대를 warning 색으로 (디자인 규칙) */
export const usageWarnPercent = 80
/** 사용률이 이 값(%) 이상이면 막대를 danger 색으로 (디자인 규칙) */
export const usageDangerPercent = 90
