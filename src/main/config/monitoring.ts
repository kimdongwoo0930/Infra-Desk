// 서버의 값을 읽을 때의 시간과 크기

/** 빠른 읽기를 기다리는 시간(ms). 맥은 1초를 재는 것이 든다. 늘리면 멈춘 서버의 다음 읽기가 그만큼 밀린다 */
export const fastReadTimeoutMs = 8_000
/** 느린 읽기를 기다리는 시간(ms) */
export const slowReadTimeoutMs = 15_000
/** 읽기 하나의 출력 상한(byte). 장치가 많은 서버도 수십 KB다 */
export const readMaxBytes = 256 * 1024
/** 응답 시간을 재며 답을 기다리는 시간(ms). 넘으면 값이 없다. 연결은 끊지 않는다 */
export const roundTripTimeoutMs = 3_000
/** 두 읽기 사이가 이보다 짧으면(초) 차이를 계산하지 않는다. 값이 크게 흔들린다 */
export const minGapSec = 0.5
/** 두 읽기 사이가 이보다 길면(초) 차이를 계산하지 않는다. 지난 평균이라 지금의 값이 아니다 */
export const maxGapSec = 150
/** 네트워크·디스크 장치를 이만큼까지 읽는다 */
export const devicesMax = 64
/** 리눅스에서 stat하는 마운트의 수. 늘리면 마운트가 많은 서버에서 프로세스를 그만큼 더 띄운다 */
export const mountsReadMax = 64
/** 디스크(마운트)를 이만큼까지 받는다 */
export const disksMax = 32
/** 장치 이름의 글자 수 */
export const deviceNameMaxChars = 32
/** 마운트 이름의 글자 수 */
export const mountNameMaxChars = 200
