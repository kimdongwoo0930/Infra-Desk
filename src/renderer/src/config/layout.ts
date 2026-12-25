// 화면의 폭과 끌기. 패널 폭의 범위는 설정의 범위(SETTING_RANGES)를 같이 쓴다

/** 창이 이보다 좁으면 파일 패널을 접는다(px). 늘리면 더 일찍 접힌다 */
export const narrowWindowPx = 1200
/** 패널을 넓혀도 가운데에 남기는 폭(px). 늘리면 패널을 덜 넓힐 수 있다 */
export const centerMinPx = 360
/** 패널 경계를 방향키로 한 번 옮기는 폭(px) */
export const resizeKeyStepPx = 16
/** 이만큼 움직여야 끌기로 본다(px). 줄이면 누르려다 끌릴 수 있다 */
export const dragStartPx = 5
/** 목록 위아래 끝에서 이 안에 들어오면 스크롤한다(px) */
export const dragScrollEdgePx = 28
/** 끄는 동안 한 화면 갱신마다 스크롤하는 거리(px). 늘리면 빨리 넘어간다 */
export const dragScrollStepPx = 8
