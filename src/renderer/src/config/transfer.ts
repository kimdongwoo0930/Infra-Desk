// 전송 목록의 화면

/** 속도는 최근 이만큼(ms)의 평균. 늘리면 덜 출렁이고 늦게 따라온다 */
export const transferSpeedWindowMs = 4000
/** 처음 이만큼(ms)은 속도를 보이지 않는다. 줄이면 처음 값이 크게 틀린다 */
export const transferSpeedAfterMs = 1000
/** 받는 것이 멈춰 있어도 이 간격(ms)으로 속도를 다시 센다 */
export const transferTickMs = 1000
/** 목록에서 이만큼의 높이(px)를 넘으면 굴린다. 다섯 줄 */
export const transferListMaxPx = 300
