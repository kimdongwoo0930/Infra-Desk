// 앱이 쓰는 파일의 크기와 다시 시도하는 간격

/** 설정 파일들의 크기(byte). 넘으면 우리가 쓴 것이 아니라고 보고 옆으로 치운다 */
export const jsonFileMaxBytes = 5 * 1024 * 1024
/** 예전에 화면에 저장해 둔 설정 글의 길이. 넘으면 가져오지 않는다 */
export const legacySettingsMaxChars = 64 * 1024
/** Windows에서 파일이 잡혀 있을 때 처음 다시 해 보기까지(ms). 시도마다 두 배가 된다 */
export const renameRetryFirstMs = 20
/** 데이터 폴더에 쓸 수 있는지 볼 때 써 보는 크기(byte). 늘리면 빈 공간이 그만큼 필요하다 */
export const writeProbeBytes = 8192
