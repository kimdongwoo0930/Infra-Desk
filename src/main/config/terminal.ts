// 터미널의 셸 연결이 모으고 기다리는 정도

/** 서버의 글을 모았다가 화면에 한 번에 보내는 시간(ms). 늘리면 친 글자가 늦게 보인다 */
export const terminalBatchMs = 8
/** 이만큼(byte) 모이면 시간이 되기 전에도 보낸다 */
export const terminalBatchMaxBytes = 64 * 1024
/** 화면이 아직 다 그렸다고 알리지 않은 것이 이만큼이면 서버에서 더 읽지 않는다. 늘리면 Ctrl+C 뒤에도 글이 더 오래 올라온다 */
export const terminalUnackedHighBytes = 256 * 1024
/** 이만큼으로 줄면 다시 읽는다 */
export const terminalUnackedLowBytes = 64 * 1024
/** 보안. 읽기를 멈췄는데도 서버가 계속 보내 쌓인 것의 상한(byte). 넘으면 그 셸을 닫는다. 정상 서버는 4MiB를 넘지 않는다 */
export const terminalHeldMaxBytes = 8 * 1024 * 1024
/** 화면이 한 번에 보내는 글의 상한(글자). 넘으면 받지 않는다 */
export const terminalInputMaxChars = 1024 * 1024
/** 서버가 아직 받지 않은 입력의 상한(byte). ssh.ts의 unsentMaxBytes보다 작아야 큰 붙여넣기로 연결이 끊기지 않는다 */
export const terminalInputQueueMaxBytes = 6 * 1024 * 1024
/** 입력을 서버에 나눠 보내는 크기(byte) */
export const terminalInputChunkBytes = 32 * 1024
/** 줄과 칸의 상한 */
export const terminalSizeMax = 1000
/** 동시에 있을 수 있는 터미널 */
export const terminalsMax = 64
/** macOS 서버에만 달라고 하는 글자 설정. 리눅스에는 이 로캘이 없는 곳이 있어 보내지 않는다. 서버가 거절해도 셸은 열린다 */
export const macLocale = 'en_US.UTF-8'
/** 셸 채널을 열어 달라고 하고 기다리는 시간(ms) */
export const terminalOpenTimeoutMs = 10_000
/** 셸이 닫힌 뒤 연결도 끊기는지 보는 시간(ms). 끊기면 "셸이 끝남"이 아니라 "끊김"이다 */
export const terminalEndSettleMs = 200
