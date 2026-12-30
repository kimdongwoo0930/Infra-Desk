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
/** 빠른 읽기를 두 번(사이 pairGapMs) 하는 것은 막 붙었을 때와, 간격이 maxGapSec보다 길 때. 앞의 것과 견줄 수 있게 */
export const pairGapMs = 1_000
/** 보고 있는 서버의 디스크를 읽는 간격(ms). 보고 있지 않으면 일반 간격 */
export const slowReadWatchedMs = 60_000
/** 깨어난 뒤 연결을 살피는 동안 기다렸다 읽는다(ms) */
export const wakeReadDelayMs = 5_000
/** 마운트별 쓴 양을 기록에 넣는 간격(ms). 늘리면 기록이 작아지고 늘어나는 빠르기가 거칠어진다 */
export const diskRecordEveryMs = 60 * 60_000
/** 디스크가 늘어나는 빠르기를 말하려면 기록이 이만큼은 있어야 한다(ms) */
export const growthMinSpanMs = 24 * 60 * 60_000
/** 하루에 이보다 적게 늘면 말하지 않는다(byte) */
export const growthMinBytesPerDay = 100 * 1024 ** 2
/** 기록이 곧은 선에 이만큼은 맞아야 말한다(결정계수, 0~1). 낮추면 지웠다 쌓였다 하는 서버에서도 말한다 */
export const growthMinFit = 0.6
/** "며칠 뒤 가득 차요"는 기록이 이만큼 있고(ms), 그 날이 이 안(일)일 때만 */
export const fullForecastSpanMs = 3 * 24 * 60 * 60_000
export const fullForecastMaxDays = 60
/** 기록 파일 하나(하루)의 상한(byte). 넘으면 그날은 더 적지 않고, 읽을 때도 여기까지만 */
export const historyDayMaxBytes = 4 * 1024 * 1024
/** 기록을 읽을 때 한 번에 읽는 크기(byte). 늘리면 읽는 동안 앱이 더 멈칫한다 */
export const historyReadBytes = 32 * 1024
/** 지난 기록을 지우는 때를 보는 간격(ms) */
export const historyCleanupCheckMs = 60 * 60_000
/** 이보다 앞선 시각의 줄은 믿지 않는다(ms). 시계를 되돌린 뒤의 줄 */
export const historyFutureSlackMs = 5 * 60_000

/** 읽기가 이만큼까지 이어서 실패해도 화면은 앞의 값을 둔다 */
export const keptMisses = 1

/** 서버가 답한 글의 한 줄이 이보다 길면 버린다. 긴 줄은 읽는 데 오래 걸려 앱이 멈칫한다 */
export const lineMaxChars = 4096
/** 느린 읽기가 처음 시간을 넘긴 서버는 이만큼 쉬고(ms), 또 넘기면 앱을 끌 때까지 읽지 않는다. 서버에 멈춘 프로세스가 쌓이지 않게 */
export const slowRetryAfterTimeoutMs = 10 * 60_000
/** 느린 읽기를 하던 중에 연결이 끊기면 다음 연결에서 이만큼 쉬고 읽는다(ms). 서버에 멈춘 것이 남았을 수 있다 */
export const slowRestAfterCutMs = 3 * 60_000
/** 빠른 읽기가 이어서 이만큼 시간을 넘기면 간격을 두 배씩 늘린다 */
export const fastTimeoutsBeforeBackoff = 2
/** 늘린 간격의 상한(ms) */
export const fastBackoffMaxMs = 5 * 60_000

/** 개요를 보고 있는 서버의 열린 포트를 읽는 간격(ms) */
export const portsReadMs = 60_000
/** 개요를 열 때 앞의 읽기에서 이만큼은 지나야 다시 읽는다(ms). 서버를 빠르게 옮겨 다녀도 쌓이지 않게 */
export const portsMinGapMs = 5_000
/** 열린 포트의 목록을 기다리는 시간(ms) */
export const portsTimeoutMs = 10_000
/** 프로그램 이름 찾기를 기다리는 시간(ms). 열린 파일이 많은 서버는 오래 걸린다 */
export const portNamesTimeoutMs = 15_000
/** 듣고 있는 소켓을 파일(tcp, tcp6)마다 이만큼까지 읽는다. 늘리면 이름을 찾는 일도 그만큼 는다 */
export const portsMax = 512
/** 비밀번호를 묻지 않는 sudo로 저절로 이름을 찾는 간격(ms). 부를 때마다 서버의 sudo 기록에 줄이 남는다 */
export const sudoNamesEveryMs = 10 * 60_000
/** sudo를 묻다가 답을 못 받은 서버에 다시 묻기까지(ms). 거듭 끊기는 서버의 sudo 기록이 쌓이지 않게 */
export const sudoAskAgainMs = 10 * 60_000
/** 많이 쓰는 프로그램: 한 번에 읽는 프로세스의 수, 출력 상한(byte), 기다리는 시간(ms) */
export const processesMax = 8000
export const processesMaxBytes = 1024 * 1024
export const processesTimeoutMs = 8_000
/** 계정과 유닛을 한 번에 묻는 pid의 수 */
export const processesAskMax = 200
/** 화면에 보내는 줄의 수(CPU와 메모리의 차례마다) */
export const processRowsMax = 20
/** 서버가 1초의 틱 수를 말하지 않으면(getconf가 없음) 이 값으로. 리눅스는 100 */
export const clockTicks = 100
/** 서버가 바쁜데 표의 합이 이만큼(%p) 모자라면 "짧게 돌고 끝난 프로그램"이라고 적는다 */
export const programUnseenOver = 10
/** 서버가 준 프로그램·유닛·계정 이름의 글자 수 */
export const programNameMaxChars = 64

/** "확인할 것". CPU·메모리·디스크의 선은 설정에 있다 */
/** CPU·메모리·응답 시간 같은 것을 보는 창(ms). 다 차기 전에는 말하지 않는다 */
export const checkWindowMs = 5 * 60_000
/** 값 사이가 이보다 벌어지면(ms) 창을 처음부터 다시 채운다. 읽는 간격이 이보다 길면 보고 있을 때만 판단한다 */
export const checkMaxGapMs = 150_000
/** 켜지는 선보다 이만큼(%p) 내려가야 꺼진다. 선의 절반보다 크게 내려가라고 하지는 않는다 */
export const checkOffBelowPercent = 5
export const stealCheckPercent = 10
export const iowaitCheckPercent = 30
export const lossCheckPercent = 5
export const inodeCheckPercent = 90
/** 디스크·메모리가 이 이상이면 빨갛게 */
export const checkDangerPercent = 95
/** 이 안(일)에 가득 차면 알린다 */
export const growthCheckDays = 7
/** 응답 시간: 평소의 slowTimes배 이상이고 slowOverMs 이상 크면 켜지고, slowOffTimes배와 평소+slowOffOverMs 가운데 큰 것 아래면 꺼진다 */
export const slowTimes = 3
export const slowOverMs = 100
export const slowOffTimes = 2
export const slowOffOverMs = 50
/** 평소의 응답 시간을 말하려면 기록이 이만큼은 있어야 한다(ms) */
export const usualMinSpanMs = 3 * 60 * 60_000
/** 남은 기록을 다시 읽어 평소의 응답 시간과 디스크가 늘어나는 빠르기를 내는 간격(ms) */
export const usualEveryMs = 60 * 60_000
/** dropsWindowMs 안에 dropsCount번 이상 끊기면 알린다 */
export const dropsCount = 3
export const dropsWindowMs = 60 * 60_000
/** 끊긴 지 이 안(ms)이면 "여러 서버가 같이"를 셀 때 아직 넣는다 */
export const justDroppedMs = 5 * 60_000
/** 읽은 것이 없어도 판단을 다시 보는 간격(ms). 지난 끊김이 빠지는 때 */
export const checkTickMs = 30_000
/** "확인할 것"의 끊김에 적는 시각의 수 */
export const dropsShownTimes = 5
