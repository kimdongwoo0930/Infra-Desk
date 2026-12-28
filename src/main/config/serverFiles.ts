// 서버의 파일을 읽을 때의 상한과 시간. 앱이 쓰는 파일의 것은 files.ts

/** 한 폴더에서 보여주는 항목 수. 늘리면 큰 폴더가 더 보이지만 읽기와 화면이 느려진다 */
export const folderMaxEntries = 10_000
/** 이보다 긴 이름(byte)은 버린다. 늘리면 서버가 지어낸 긴 이름이 메모리를 더 먹는다 */
export const fileNameMaxBytes = 1024
/** 한 폴더에서 링크가 가리키는 것을 물어보는 수. 늘리면 링크 많은 폴더가 늦게 열리고, 줄이면 뒤의 링크는 펼칠 수 없다 */
export const linkLookupMax = 500
/** 링크를 동시에 물어보는 수. 늘리면 빨리 열리지만 서버에 한꺼번에 많이 묻는다 */
export const linkLookupParallel = 8
/** SFTP 요청 하나의 답을 기다리는 시간(ms). 늘리면 느린 서버를 더 기다리고, 줄이면 더 빨리 포기한다 */
export const sftpRequestTimeoutMs = 15_000
/** SFTP 채널이 열리기를 기다리는 시간(ms). 늘리면 느린 서버를 더 기다린다 */
export const sftpOpenTimeoutMs = 10_000
/** 폴더 하나를 다 읽는 데 쓰는 시간(ms). 넘으면 읽은 데까지만 보인다. 늘리면 느린 큰 폴더가 더 보인다 */
export const folderReadMaxMs = 30_000
