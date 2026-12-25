// 앱 창과 켜고 끄는 데 쓰는 숫자

/** 처음 창의 폭과 높이(px) */
export const windowWidthPx = 1440
export const windowHeightPx = 900
/** 창을 줄일 수 있는 끝(px). 줄이면 화면이 겹치거나 잘릴 수 있다 */
export const windowMinWidthPx = 1024
export const windowMinHeightPx = 640
/** 맥의 창 버튼 자리(px). 상단 바 높이에 맞춘 값 */
export const trafficLightPosition = { x: 16, y: 15 }
/** 보안. 화면의 CSP nonce 길이(byte). 줄이면 추측하기 쉬워진다 */
export const cspNonceBytes = 16
/** 개발 때 부모 프로세스(개발 서버)가 살아 있는지 보는 간격(ms) */
export const parentCheckMs = 200
