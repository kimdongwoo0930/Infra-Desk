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
/** 파일 트리 한 줄의 높이(px). 작은 버튼 높이와 같다. 보이는 줄만 그릴 때 이 값으로 자리를 잰다 */
export const treeRowPx = 28
/** 파일 트리에서 보이는 곳 위아래로 더 그려 두는 줄 수. 늘리면 빨리 굴려도 덜 비지만 그리는 일이 는다 */
export const treeOverscanRows = 12
/** 새로고침·경로 이동이 이보다(ms) 빨리 끝나면 도는 표시를 보이지 않는다. 줄이면 빠른 서버에서 깜빡인다 */
export const spinDelayMs = 200
/** 도는 표시를 한 번 보이면 이만큼(ms)은 둔다. 늘리면 답이 온 뒤에도 더 돈다 */
export const spinMinMs = 500
/** 껐다 켠 뒤 펼쳐 둔 폴더를 다시 읽을 때 한꺼번에 청하는 수. 늘리면 빨리 돌아오지만 서버에 한꺼번에 많이 묻는다 */
export const treeRestoreParallel = 4

/** 삭제하기 전에 살펴보는 것이 이보다 길면 "살펴보는 중"을 보인다 */
export const removeLookNoticeMs = 300
/** 지우다 끝을 모르게 됐으면 지운 것이 트리에서 사라질 때까지 이 간격으로 차례로 다시 읽는다 */
export const rereadAgainMs = [2000, 5000, 15_000, 30_000]
/** 여러 개를 붙여넣는 동안 붙일 폴더를 다시 읽는 간격(ms) */
export const pasteRereadMs = 1000
