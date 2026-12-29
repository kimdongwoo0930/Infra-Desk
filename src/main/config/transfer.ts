// 전송(다운로드, 업로드)의 크기와 상한. 2026-12-29에 루프백과 느린·지연 회선을 흉내 내 재고 정했다

/** 한 번에 청하는 조각(byte). 패킷 하나(32KiB)에 머리말까지 담기게 조금 작게 둔다. 늘리면 서버가 큰 조각을 알리지 않을 때 요청이 두 번으로 나뉜다. 늘려도 같은 양을 청해 두면 먼 회선의 속도는 같다 */
export const transferChunkBytes = 31 * 1024
/** 채널 하나에서 받기를 한꺼번에 청하는 조각 수. 그 채널의 파일들이 나눠 쓴다. SSH 채널의 받는 창(2MB)이 절반에서 다시 차서 32개(약 1MiB)를 넘겨도 빨라지지 않는다 */
export const transferReadParallel = 32
/** 한 서버에서 옮기는 데 쓰는 SFTP 채널 수. 늘리면 먼 서버에서 그만큼 빨라지지만, 서버가 연결 하나에 주는 채널 수(보통 10) 안이어야 한다 */
export const transferFilesPerServer = 2
/** 전송 연결 하나에서 한꺼번에 도는 글(해시, 덮어쓰기, 확인)의 수. SFTP 채널(먼저 연 것, transferFilesPerServer, 관리자 통로)과 더해 서버가 연결에 주는 수(보통 10)보다 작아야 한다 */
export const transferScriptsMax = 4
/** 혼자 돌려도 서버가 채널을 열어 주지 않을 때 다시 해 보기까지(ms). 방금 닫은 채널이 서버에서 닫히기를 기다린다. 다 쓰면 줄을 멈추고 나중에 이어 한다 */
export const transferChannelRetryMs = [100, 300, 1000]
/** 한 번에 고른 것과 그 안의 항목 수. 넘으면 시작하지 않는다. 늘리면 목록을 그만큼 메모리에 쥔다 */
export const transferMaxEntries = 50_000
/** 폴더를 따라 들어가는 깊이. 서버가 끝없는 폴더를 지어내도 여기서 멈춘다 */
export const transferMaxDepth = 64
/** 크기가 0이라고 하는데 내용이 있는 파일(/proc)을 받는 상한(byte). 끝이 없는 것도 여기서 멈춘다 */
export const transferUnknownMaxBytes = 64 * 1024 * 1024
/** 크기를 0이라고 하는 파일을 한 줄(고른 것 하나)에서 합쳐 받는 상한(byte) */
export const transferUnknownTotalBytes = 256 * 1024 * 1024
/** 받는 중에 크기가 예상과 다르면 이 PC에 이만큼은 남긴다(byte). 훑은 크기 그대로인 파일에는 걸지 않는다 */
export const transferReserveBytes = 500 * 1000 * 1000
/** 크기를 모르는 파일을 받을 때 남은 공간을 다시 보는 간격(byte) */
export const transferSpaceCheckBytes = 16 * 1024 * 1024
/** 받은 파일에 "인터넷에서 받음" 표시를 붙이는 명령을 기다리는 시간(ms). 늘리면 느린 디스크를 더 기다리고, 그동안 그 파일은 이름을 얻지 못한다 */
export const markTimeoutMs = 5000
/** 줄마다 기억하는 실패한 파일의 수 */
export const transferFailuresKept = 10
/** 서버를 목록에서 지울 때 그 서버에 남긴 임시 파일을 지우려고 기다리는 가장 긴 시간(ms) */
export const transferRemoveTidyMs = 3000
/** 끝난 관리자 줄이 root의 임시 폴더를 치우기를 기다리는 가장 긴 시간(ms). 넘으면 '끝'을 먼저 알린다. 늘리면 느린 서버를 더 기다린다 */
export const transferRootTidyMaxMs = 5000
/** 이름을 훑고 견줄 때 main이 쉬지 않고 도는 가장 긴 시간(ms). 늘리면 조금 빨리 끝나지만 그동안 화면의 요청에 늦게 답한다 */
export const transferPlanSliceMs = 30
/** 진행을 화면에 알리는 가장 짧은 간격(ms). 줄이면 막대가 자주 움직이지만 화면이 그만큼 바빠진다 */
export const transferNotifyMs = 250
/** 채널 하나에서 동시에 옮기는 파일 수. 작은 파일이 많을 때 왕복을 겹친다. 늘리면 먼 서버에서 빨라지지만 열어 두는 파일이 그만큼 는다 */
export const transferFilesPerChannel = 8
/** 올리기를 한꺼번에 청해 두는 조각 수(연결 하나에서 모두 합쳐, 약 2MiB). config/ssh.ts의 unsentMaxBytes(8MiB)보다 넉넉히 작아야 연결이 끊기지 않는다 */
export const transferUploadParallel = 64
/** 덮어쓰기 명령 한 번에 옮겨 담는 파일 수와 경로 길이의 합(byte). 늘리면 왕복이 줄지만, 경로 길이는 서버의 인자 상한(128KB) 안이어야 한다 */
export const replaceBatchMax = 50
export const replaceBatchMaxPathBytes = 8 * 1024
/** 덮어쓰기 명령을 기다리는 시간(ms): 이만큼에 옮겨 담는 크기를 아래 속도로 나눈 것을 더한다. 늘리면 느린 디스크를 더 기다린다 */
export const replaceBaseMs = 60_000
export const replaceMinBytesPerSecond = 5_000_000
/** 결과를 못 받은 앞의 덮어쓰기가 같은 파일에서 아직 도는지 다시 묻는 간격과, 기다리는 시간(ms). 넘으면 그 파일은 올리지 않는다 */
export const replaceWaitPollMs = 1000
export const replaceWaitMaxMs = 60_000
/** 한 번에 서버에 폴더를 읽고 만드는 수. 늘리면 폴더가 많을 때 먼 서버에서 빨라지지만 서버에 한꺼번에 많이 묻는다 */
export const transferFolderParallel = 8
/** 끊긴 파일을 이어 붙이는 가장 작은 watermark(byte). 이보다 적게 옮긴 것은 처음부터 한다(확인하는 왕복이 더 비싸다) */
export const resumeMinBytes = 8 * 1024 * 1024
/** 이어 붙이기 전에 watermark 앞의 이만큼(byte)을 연 손잡이로 읽어 견준다 */
export const resumeTailBytes = 1024 * 1024
/** 앞부분의 해시를 재는 명령을 기다리는 시간(ms): 이만큼에 크기를 아래 속도로 나눈 것을 더한다. 넘으면 처음부터 */
export const resumeHashBaseMs = 60_000
export const resumeHashMinBytesPerSecond = 10_000_000
/** 조회 연결은 살아 있는데 전송 연결만 끊겼을 때 스스로 다시 해 보는 간격(ms). 다 쓰면 다음에 연결됐을 때나 단추를 눌렀을 때 */
export const resumeRetryMs = [3000, 15_000, 60_000]
/** 다시 붙은 뒤 이만큼 옮겼거나(byte) 이만큼 붙어 있었으면(ms) 위의 횟수를 처음부터 센다 */
export const resumeRetryResetBytes = 8 * 1024 * 1024
export const resumeRetryResetMs = 60_000
/** 앞의 덮어쓰기가 아직 끝나지 않아 멈춘 줄에 다시 물어보는 간격(ms) */
export const resumeBusyRetryMs = 60_000
/** 전송 목록을 도는 동안 디스크에 적는 간격(ms). 강제로 꺼지면 마지막에 적은 데까지 남는다 */
export const resumeSaveMs = 3000
/** 덮어쓰기 명령을 보내기 앞서 적히기를 기다리는 상한(ms). 적지 못해도 전송은 계속한다 */
export const resumeSaveWaitMs = 5000
/** 저장해 둔 전송 목록의 상한: 줄의 수와 계획 파일 하나의 크기(byte) */
export const resumeLinesMax = 500
export const resumePlanMaxBytes = 128 * 1024 * 1024

/** 줄의 까닭에 적는 폴더 이름의 길이. 넘으면 줄이고 전체 경로는 말풍선에 */
export const transferFolderNameMaxChars = 24
