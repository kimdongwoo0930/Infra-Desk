// 앱이 쓰는 파일의 크기와 다시 시도하는 간격

/** 설정 파일들의 크기(byte). 넘으면 우리가 쓴 것이 아니라고 보고 옆으로 치운다 */
export const jsonFileMaxBytes = 5 * 1024 * 1024
/** 예전에 화면에 저장해 둔 설정 글의 길이. 넘으면 가져오지 않는다 */
export const legacySettingsMaxChars = 64 * 1024
/** Windows에서 파일이 잡혀 있을 때 처음 다시 해 보기까지(ms). 시도마다 두 배가 된다 */
export const renameRetryFirstMs = 20
/** 데이터 폴더에 쓸 수 있는지 볼 때 써 보는 크기(byte). 늘리면 빈 공간이 그만큼 필요하다 */
export const writeProbeBytes = 8192
/** 명령 기록의 하루 파일 크기(byte). 넘으면 그날의 읽기 명령은 더 적지 않는다. 변경·위험 명령은 계속 적는다 */
export const commandLogDayMaxBytes = 5 * 1024 * 1024
/** 명령 기록을 셀 때 한 번에 읽는 크기(byte). 늘리면 큰 파일을 셀 때 화면 요청이 더 기다린다 */
export const commandLogReadBytes = 64 * 1024
/** 명령 기록에 넣는 서버 이름의 글자 수. 늘리면 이름이 긴 서버의 기록이 하루 상한에 빨리 닿는다 */
export const commandLogNameMaxChars = 64
/** 켜 둔 채 날짜가 바뀌었는지 보는 간격(ms) */
export const commandLogCleanupCheckMs = 60 * 60_000

/** 주기 읽기의 실패를 서버와 명령마다 한 시간에 이만큼까지 적는다. 실패와 성공을 번갈아 하면 하루 한도가 찬다 */
export const failureLinesPerHour = 4
