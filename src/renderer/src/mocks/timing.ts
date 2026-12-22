// 가짜 구현이 쓰는 시간 값. 읽는 간격처럼 설정에 있는 것은 설정값을 쓴다
export const LATENCY_MS = 150
export const OVERVIEW_FIRST_MS = 800
export const CHECK_STEP_MS = 600
export const FIRST_CHECK_MS = 1200
/** 응답 없는 서버를 다시 확인하는 간격(분). 설정의 최대값을 넘지 않는다 */
export const RETRY_STEPS_MIN = [1, 2, 5]
export const HISTORY_POINTS = 60
export const UPDATE_CHECK_MS = 1200

export const SECOND = 1000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
