// 전송(다운로드, 업로드)의 크기와 상한. 2026-12-29에 루프백과 느린·지연 회선을 흉내 내 재고 정했다

/** 한 번에 청하는 조각(byte). 패킷 하나(32KiB)에 머리말까지 담기게 조금 작게 둔다. 늘리면 서버가 큰 조각을 알리지 않을 때 요청이 두 번으로 나뉜다. 늘려도 같은 양을 청해 두면 먼 회선의 속도는 같다 */
export const transferChunkBytes = 31 * 1024
/** 파일 하나에서 받기를 한꺼번에 청하는 조각 수. SSH 채널의 받는 창(2MB)이 절반에서 다시 차서 32개(약 1MiB)를 넘겨도 빨라지지 않는다 */
export const transferReadParallel = 32
/** 한 서버에서 동시에 받는 파일 수. 파일마다 채널 하나라 늘리면 먼 서버에서 그만큼 빨라지지만, 서버가 연결 하나에 주는 채널 수(보통 10) 안이어야 한다 */
export const transferFilesPerServer = 2
/** 한 번에 고른 것과 그 안의 항목 수. 넘으면 시작하지 않는다. 늘리면 목록을 그만큼 메모리에 쥔다 */
export const transferMaxEntries = 50_000
/** 폴더를 따라 들어가는 깊이. 서버가 끝없는 폴더를 지어내도 여기서 멈춘다 */
export const transferMaxDepth = 64
/** 크기가 0이라고 하는데 내용이 있는 파일(/proc)을 받는 상한(byte). 끝이 없는 것도 여기서 멈춘다 */
export const transferUnknownMaxBytes = 64 * 1024 * 1024
/** 진행을 화면에 알리는 가장 짧은 간격(ms). 줄이면 막대가 자주 움직이지만 화면이 그만큼 바빠진다 */
export const transferNotifyMs = 250
