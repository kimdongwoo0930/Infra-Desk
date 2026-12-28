// 전송 목록의 화면

/** 속도는 최근 이만큼(ms)의 평균. 늘리면 덜 출렁이고 늦게 따라온다 */
export const transferSpeedWindowMs = 4000
/** 처음 이만큼(ms)은 속도를 보이지 않는다. 줄이면 처음 값이 크게 틀린다 */
export const transferSpeedAfterMs = 1000
/** 받는 것이 멈춰 있어도 이 간격(ms)으로 속도를 다시 센다 */
export const transferTickMs = 1000
/** 목록에서 이만큼의 높이(px)를 넘으면 굴린다. 다섯 줄 */
export const transferListMaxPx = 300
/** 끌어 온 파일이 접힌 폴더 위에 이만큼(ms) 머물면 펼친다 */
export const dropOpenFolderMs = 700
/** 업로드가 끝난 뒤 트리를 다시 읽기 전에 이만큼(ms) 모은다. 여러 줄이 잇달아 끝나도 한 번만 읽게 */
export const uploadRereadBatchMs = 200
/** 취소했거나 멈춘 업로드는 서버의 임시 파일을 지우는 중일 수 있어 이만큼(ms) 뒤에 한 번 더 읽는다 */
export const uploadRereadAgainMs = 1500
