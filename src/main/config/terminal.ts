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

// tmux (제어 모드)

/** 이 판부터는 읽기를 멈춰도 서버의 tmux가 메모리를 쌓지 않는다. 낮으면 main은 계속 읽고 밀린 것을 버린다 */
export const tmuxPausableVersion = [3, 2] as const
/** send-keys 한 줄에 담는 입력(byte). tmux가 받는 줄은 9,900자 안팎이라 크게 늘리면 그 줄이 통째로 사라진다 */
export const tmuxInputLineBytes = 512
/** 답을 받지 않은 채 보내 두는 입력(byte). 16진수로 적어서 실제로는 약 3배가 나간다. 늘리면 큰 붙여넣기가 빨라지고 ^C가 늦게 간다 */
export const tmuxInputWindowBytes = 16 * 1024
/** 보안. 제어 모드에서 담는 한 줄의 상한(byte). 명령 답의 줄이면 그 답만 버리고, 그 밖의 줄이면 그 터미널을 닫는다 */
export const controlLineMaxBytes = 4 * 1024 * 1024
/** 보안. 끝나지 않은 줄의 조각이 이만큼 모이면 하나로 합친다. 1byte씩 오면 조각을 담는 자리가 글보다 100배 넘게 크다 */
export const controlLineMaxParts = 1024
/** 보안. 담는 명령 답 하나의 상한(byte). 넘으면 버린다. 기록을 다시 읽는 답이 가장 크다 */
export const controlReplyMaxBytes = 16 * 1024 * 1024
/** 보안. 담는 명령 답 하나의 줄 수. 빈 줄은 byte 상한에 잘 안 걸려서 따로 둔다 */
export const controlReplyMaxLines = 20_000
/** 보안. 버리는 답이라도 이만큼(byte) 넘게 끝나지 않으면 그 터미널을 닫는다 */
export const controlDrainMaxBytes = 256 * 1024 * 1024
/** 다시 채울 때 화면의 줄 수(scrollbackLines)부터 읽고, 답이 상한을 넘으면 이 줄 수로 줄여 다시 읽는다. 0이면 지금 화면만 */
export const tmuxRefillFallbackLines = [1000, 100, 0] as const
/**
 * 보안. 다시 채우는 답을 기다리는 전체 시간(ms). 글이 계속 와도 늘지 않는다. 칸의 글이 답의 끝을 흉내 내면 화면이 빈 채 멈춘다.
 * 보통의 기록(5,000줄, 수 MB)은 몇 초면 오고, 답의 상한(16MiB)까지 찬 것도 2.3Mbps면 들어온다
 */
export const tmuxRefillDeadlineMs = 60_000
/**
 * 보안. 제어 모드의 답 하나가 열린 채(%begin 뒤 %end 전) 있을 수 있는 시간(ms). 넘으면 끊긴 것으로 친다.
 * 닫히지 않는 답은 뒤의 출력을 모두 삼켜서 화면이 언 채 친 글만 서버로 간다. 늘리면 그만큼 오래 얼어 있는다
 */
export const controlReplyMaxMs = tmuxRefillDeadlineMs
/** 우리 칸을 알기 전에 온 출력을 들고 있는 상한(byte). 넘으면 오래된 것부터 버린다 */
export const controlEarlyMaxBytes = 1024 * 1024
/** 그때 조각 하나를 들고 있는 데 드는 몫(byte). 내용이 빈 조각도 이만큼으로 센다 */
export const controlEarlyEntryBytes = 128
/** 3.2보다 낮은 판에서 화면이 이만큼(byte) 밀리면 중간을 버리고, 따라온 뒤 다시 채운다 */
export const tmuxDropUnackedBytes = 1024 * 1024
/** 버린 뒤 다시 채우는 가장 짧은 간격(ms) */
export const tmuxRefillMinMs = 500
/** × 뒤 세션이 끝난 것을 기다리는 시간(ms). 지나면 적어 두고 다음에 끝낸다 */
export const tmuxEndTimeoutMs = 3000
/** "server exited unexpectedly"면 이만큼(ms) 뒤에 한 번 더 연다 */
export const tmuxRetryMs = 300
/** 한 번에 끝내는 남은 세션 수 */
export const tmuxEndBatch = 20
/** 3.2 전의 tmux에서 잠깐 옮겨 가 있는 빈 세션이 스스로 끝나는 때(초). 보통은 그 전에 지운다 */
export const tmuxParkSeconds = 86_400

// 남은 세션 정리

/** 서버의 답에서 읽는 칸과 프로세스의 줄 수 상한 */
export const leftoverPanesMax = 500
export const leftoverProcessesMax = 20_000
/** 찾는 명령의 답 크기(byte). 프로세스가 많은 서버를 생각한다 */
export const leftoverOutputMaxBytes = 2 * 1024 * 1024
/** 알림에 보이는 프로그램 이름의 길이 */
export const leftoverProgramMaxChars = 32

/** tmux 설치를 입력한 뒤 생겼는지 조용히 확인하는 간격과 그만두는 때(ms) */
export const tmuxInstallPollMs = 5000
export const tmuxInstallWaitMs = 10 * 60_000
/** 새 셸에 명령을 넣을 때: 줄 편집을 켰다고 알린 뒤, 알리지 않는 셸이 조용해진 뒤, 아무리 늦어도(ms) */
export const typeReadyQuietMs = 200
export const typeQuietMs = 3000
export const typeMaxWaitMs = 15_000
/** 서버를 목록에서 지울 때 남은 세션이 끝나기를 기다리는 가장 긴 시간(ms). 넘으면 기다리지 않고 지운다 */
export const removeEndWaitMs = 2000
