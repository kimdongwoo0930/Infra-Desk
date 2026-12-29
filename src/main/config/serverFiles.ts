// 서버의 파일을 읽을 때의 상한과 시간. 앱이 쓰는 파일의 것은 files.ts

/** 한 폴더에서 보여주는 항목 수. 늘리면 큰 폴더가 더 보이지만 읽기와 화면이 느려진다 */
export const folderMaxEntries = 10_000
/** 이보다 긴 이름(byte)은 버린다. 늘리면 서버가 지어낸 긴 이름이 메모리를 더 먹는다 */
export const fileNameMaxBytes = 1024
/** 한 폴더에서 링크가 가리키는 것을 물어보는 수. 늘리면 링크 많은 폴더가 늦게 열리고, 줄이면 뒤의 링크는 펼칠 수 없다 */
export const linkLookupMax = 500
/** 링크를 동시에 물어보는 수. 늘리면 빨리 열리지만 서버에 한꺼번에 많이 묻는다 */
export const linkLookupParallel = 8
/** 붙여넣기 전에 한꺼번에 살펴보는 수 */
export const pasteLookParallel = 8
/** SFTP 요청 하나의 답을 기다리는 시간(ms). 늘리면 느린 서버를 더 기다리고, 줄이면 더 빨리 포기한다 */
export const sftpRequestTimeoutMs = 15_000
/** SFTP 채널이 열리기를 기다리는 시간(ms). 늘리면 느린 서버를 더 기다린다 */
export const sftpOpenTimeoutMs = 10_000
/** 폴더 하나를 다 읽는 데 쓰는 시간(ms). 넘으면 읽은 데까지만 보인다. 늘리면 느린 큰 폴더가 더 보인다 */
export const folderReadMaxMs = 30_000

/** 큰 파일에서 앞과 뒤를 각각 이만큼(byte) 보여준다. 늘리면 더 보이지만 여는 것이 느려진다 */
export const fileEndsBytes = 256 * 1024
/** 파일을 읽을 때 한 번에 청하는 크기(byte). 패킷 하나(32KiB)에 머리말까지 담기게 조금 작게 둔다. 늘리면 그만큼 못 담는 서버에서 요청이 두 배가 된다 */
export const fileChunkBytes = 31 * 1024
/** 동시에 청하는 조각 수의 위. 늘리면 먼 서버에서 빨리 열리지만 서버에 한꺼번에 많이 묻는다 */
export const fileReadParallel = 16
/** 처음에 동시에 청하는 조각 수. 답이 빠르면 늘린다 */
export const fileReadParallelStart = 2
/**
 * 답이 가장 빨랐을 때보다 덜 늦어지면(ms) 동시에 청하는 수를 하나 늘리고, 많이 늦어지면 하나 줄인다.
 * 읽는 동안 같은 연결의 트리가 이만큼 밀린다. 늘리면 느린 회선에서 더 빨리 읽지만 트리가 답답해진다
 */
export const fileReadQueueLowMs = 250
export const fileReadQueueHighMs = 750
/** 파일 하나를 읽는 데 쓰는 시간의 끝(ms). 답이 계속 와도 여기서 그만둔다. 늘리면 아주 느린 회선에서도 더 기다린다 */
export const fileReadMaxMs = 600_000
/** 읽은 때의 모습을 기억하는 파일 수. 열어 둔 파일이 이보다 많으면 오래된 것은 다시 읽어야 저장된다 */
export const fileSnapshotsMax = 1000

/** 저장할 때 한꺼번에 보내는 조각 수. 늘리면 먼 서버에서 빨리 올라가지만 그동안 트리가 답답해진다 */
export const fileWriteParallel = 8
/** cksum을 한 번에 셈하는 크기(byte). 그 사이마다 쉰다. 늘리면 조금 빨리 끝나지만 그동안 앱이 멈칫한다 */
export const cksumPieceBytes = 1024 * 1024
/** 끝을 모르는 저장을 다시 연결된 뒤에 볼 때, 옛것도 새것도 아니면(아직 쓰는 중) 다시 보는 간격(ms)과 횟수 */
export const settleEveryMs = 3000
export const settleRetries = 3
/** 서버 안에서 임시 파일을 원래 파일에 옮겨 담는 시간(ms). 늘리면 느린 디스크를 더 기다린다 */
export const fileCopyMaxMs = 60_000

/** 비밀번호를 기억하는 시간은 창의 도움말에도 적혀서 shared에 있다 */
export { adminIdleMs, adminMaxMs } from '../../shared/config/limits'
/** 관리자 통로(root의 sftp-server)를 쓰고 나서 이만큼 쉬면 닫는다. 늘리면 다시 여는 일이 줄지만 root로 도는 것이 서버에 오래 남는다 */
export const adminChannelIdleMs = 30_000
/** sudo의 물음이나 시작 표시를 기다리는 시간(ms). 늘리면 느린 서버를 더 기다리고, 답 없는 sudo(2단계 인증 등)를 늦게 포기한다 */
export const sudoWaitMs = 20_000
/** 시작 표시 앞에 서버가 찍는 글(.bashrc 등)을 참는 크기(byte). 늘리면 수다스러운 서버도 받지만 메모리를 더 쓴다 */
export const sudoNoiseMaxBytes = 64 * 1024
/** 화면이 잠기거나 잠자기에 들어가면 관리자 비밀번호를 지운다 */
export const adminForgetOnLock = true

export { sudoPasswordMaxChars } from '../../shared/config/limits'

/** 지우기 전에 폴더 하나를 세는 시간(ms). 넘으면 수를 모른 채 묻는다 */
export const removeCountMs = 20_000
/** 폴더 하나를 지우는 시간(ms). 넘으면 끝났는지 모른다고 알린다 */
export const removeMaxMs = 10 * 60_000
/** 복사 하나의 시간(ms). 넘으면 멈춘다 */
export const copyTreeMaxMs = 30 * 60_000

/** 삭제하기 전에 살펴볼 때 SFTP에 나란히 묻는 수 */
export const removeLookParallel = 16

/** 거절의 글에 넣을 걸린 폴더. 서버가 준 것이 이보다 길면 말하지 않고, 보일 때는 가운데를 줄인다 */
export const refusedPathMaxChars = 4096
export const refusedPathShownChars = 200
