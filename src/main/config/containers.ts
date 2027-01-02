// 컨테이너를 읽을 때의 시간과 크기. 서버의 답은 컨테이너를 만든 사람이 정하는 것이라 모두 상한을 둔다

/** docker가 어떤지 알아보는 것을 기다리는 시간(ms) */
export const containerProbeTimeoutMs = 15_000
/** 목록을 기다리는 시간(ms) */
export const containerListTimeoutMs = 15_000
/** 사용량(docker stats)을 기다리는 시간(ms). docker가 두 번 재서 답해 2초쯤은 늘 걸린다 */
export const containerStatsTimeoutMs = 20_000
/** 서버에서 docker 명령 하나를 끝내는 시간(초). timeout 명령이 있는 서버만. 위의 것보다 짧아야 서버에 멈춘 docker가 쌓이지 않는다 */
export const containerServerTimeoutSec = 12
/** 시간을 넘긴 서버는 이만큼 쉬고(ms), 또 넘기면 두 배씩 */
export const containerRestAfterTimeoutMs = 60_000
export const containerRestMaxMs = 10 * 60_000

/** 관리자 권한으로 알아본 것이 안 됐으면 이만큼은 다시 띄우지 않고(ms), 또 안 되면 두 배씩. 띄울 때마다 서버의 sudo 기록에 남는다 */
export const containerRootRetryMs = 2 * 60_000
export const containerRootRetryMaxMs = 30 * 60_000

/** 로그를 서버에서 덜어 내는 속도(byte/초). 넘치면 오래된 줄부터 버린다. 느린 선에서도 다른 읽기가 밀리지 않게 */
export const containerLogRateBytes = 500_000
/** 쉬다가 한 번에 보낼 수 있는 양(byte). 처음의 마지막 몇 줄이 들어간다 */
export const containerLogBurstBytes = 1_000_000
/** 이 PC가 채널에서 읽는 속도의 상한(byte/초). 서버에 perl이 없어 덜어 내지 못할 때의 것이라 위보다 크다 */
export const containerLogReadBytes = 750_000
/** 한 번에 화면으로 보내는 줄 수 */
export const containerLogBatchLines = 1000
/** 화면으로 보내는 간격(ms) */
export const containerLogFlushMs = 150
/** 화면이 받았다고 하기 전에 더 보내는 묶음의 수 */
export const containerLogUnackedMax = 2
/** 로그 한 줄의 글자 수 */
export const containerLogLineMaxChars = 4000
/** 로그를 여는 것을 기다리는 시간(ms) */
export const containerLogOpenTimeoutMs = 15_000
/** 서버마다 1분에 root로 로그를 여는 수. 넘으면 기다린다(띄울 때마다 sudo 기록에 남는다) */
export const containerLogRootPerMinute = 8
/** 차례를 기다리는 동안 아직 보고 있는지 보는 간격(ms) */
export const containerRootTurnCheckMs = 250

/** 환경변수의 답 상한(byte) */
export const containerEnvMaxBytes = 512 * 1024
/** 화면에 보이는 환경변수의 수 */
export const containerEnvMax = 500
/** 값 하나의 글자 수 */
export const containerEnvValueMaxChars = 4000

/** 컨테이너 하나의 마운트 수와 경로의 글자 수 */
export const containerMountsMax = 12
export const containerMountPathMaxChars = 400

/** 시작·정지·재시작을 기다리는 시간(ms). docker stop은 컨테이너가 정한 시간(compose에서 몇 분으로 늘리기도 한다)을 기다린다 */
export const containerChangeTimeoutMs = 5 * 60_000
/** 시작·재시작한 뒤 바로 꺼졌는지 한 번 더 읽는 때(ms) */
export const containerStartRecheckMs = 3_000
/** docker가 한 말에서 화면에 보이는 글자 수 */
export const containerSaidMaxChars = 300

/** 읽는 컨테이너의 수 */
export const containersMax = 200
/** 목록과 사용량 하나의 출력 상한(byte). 포트를 수천 개 연 컨테이너가 있어도 들어간다 */
export const containerOutputMaxBytes = 4 * 1024 * 1024
/** 이름·이미지·네트워크·compose 이름의 글자 수 */
export const containerNameMaxChars = 200
/** compose의 폴더, 파일, depends_on처럼 긴 라벨의 글자 수 */
export const containerLabelMaxChars = 1000
/** 컨테이너 하나의 네트워크, compose 파일, 기대는 서비스의 수 */
export const containerItemsMax = 16
/** 컨테이너 하나의 안쪽 포트가 이보다 많으면 포트를 받지 않고 "많음"만. 1-65535를 열어 둔 이미지 하나로 답이 상한을 넘는다 */
export const containerExposedPortsMax = 200
/** 컨테이너 하나의 포트 줄 수(이어진 번호는 한 줄) */
export const containerPortsMax = 64

/** 관리자 권한으로 열어 둔 통로에 이만큼 낱말이 없으면 서버의 글이 스스로 끝난다(초). 이 PC가 말없이 사라져도 root의 글이 남지 않게 */
export const containerPipeIdleSec = 5 * 60
/** 다음에 읽을 때까지가 위의 시간에서 이만큼 모자란 것보다 길면 통로를 먼저 닫는다(ms) */
export const containerPipeIdleMarginMs = 10_000
/** 서버가 통로를 끊은 것을 이만큼 지나면 잊는다(ms). 그 안에 또 끊으면 다시 여는 것을 점점 뜸하게 */
export const containerPipeDropForgetMs = 30 * 60_000
/** 아무도 보지 않은 지 이만큼이면 통로를 닫는다(ms). 탭을 오갈 때마다 sudo 기록이 남지 않게 바로 닫지 않는다 */
export const containersIdleCloseMs = 60_000
/** 읽을 수 없는 서버(Docker 없음, 꺼짐, 권한 없음)를 보는 동안 다시 알아보는 간격(ms) */
export const containersRecheckMs = 60_000
/** 돌아왔을 때 앞의 읽기에서 이만큼은 지나야 다시 읽는다(ms) */
export const containersMinGapMs = 2_000

/** sudo로 연 컨테이너 셸이 끊겼는지(바깥 셸이 살아 있는지) 보는 간격 */
export const containerShellWatchSec = 1

/** compose 재배포를 이 PC가 기다리는 시간. 넘으면 '끝났는지 몰라요'. 서버의 compose는 끝까지 간다 */
export const containerComposeTimeoutMs = 30 * 60_000
/** 결과에 남기는 출력의 줄 수와 한 줄의 글자 수 */
export const containerComposeLinesMax = 500
export const containerComposeLineMaxChars = 500
/** 화면에 출력을 다시 보내는 가장 짧은 간격 */
export const containerComposePushMs = 200
/** [이미지 새로 빌드]를 골랐을 때 기다리는 시간. 넘으면 위와 같다 */
export const containerComposeBuildTimeoutMs = 60 * 60_000
/** 따라 읽는 쪽이 사라졌을 때 서버가 결과를 두는 시간(초). 그 안에 다시 붙으면 이어서 보인다 */
export const containerDetachedKeepSec = 30 * 60
/** 끊긴 일에 다시 붙어 보는 간격(ms). 연결이 돌아오면 바로도 한다 */
export const containerReattachMs = 10_000
/** 붙어 있는데 다시 붙는 것이 이만큼 안 되면 저절로는 그만한다 */
export const containerReattachTries = 3
/** 받았다고 답한 뒤 서버의 글이 스스로 끝나기를 기다리는 시간(ms) */
export const containerFollowEndMs = 3_000

/** 끊긴 뒤 남은 셸을 끝내는 exec를 기다리는 초 */
export const containerShellEndSec = 20

/** 미리 보기에서 알리는 '값이 없는 변수'의 이름 수 */
export const containerComposeVarsMax = 10
/** 확인한 계획으로 재배포를 시작할 수 있는 시간 */
export const containerComposePlanMs = 10 * 60_000


/** 삭제한 컨테이너의 기록을 서버마다 몇 개까지 남기는지 */
export const containerRemovedMax = 100

/** [다시 켜기]에서 compose 파일을 찾는 깊이(홈, 그 밖의 곳), 곳마다의 시간(초)과 파일 수. 넘으면 찾은 것까지 */
export const containerFindHomeDepth = 5
export const containerFindSharedDepth = 3
export const containerFindSec = 8
export const containerFindMax = 100
/** 위의 글을 이 PC가 기다리는 시간(ms). 곳 셋의 시간보다 길어야 한다 */
export const containerFindTimeoutMs = 35_000
/** 파일 트리에서 보낸 경로의 글자 수 */
export const containerPathMaxChars = 4096
/** 본 적 있는 compose 스택을 서버마다 몇 개까지 기억하는지 */
export const containerKnownStacksMax = 50

/** 읽는 이미지의 수 */
export const containerImagesMax = 200

/** [띄우기]: 만들고 시작하기를 기다리는 시간. 서버의 docker도 이만큼에서 끝낸다 */
export const containerRunTimeoutMs = 60_000

/** 띄운 뒤 이만큼 지나 다시 읽어 바로 꺼졌는지 본다 */
export const containerRunRecheckMs = 5_000
/** 바로 꺼졌던 것이 켜진 채 이만큼 넘게 보였으면 [지우고 다시 띄우기]의 것에서 뺀다 */
export const containerCrashForgetMs = 10_000

/** 지우기 전에 설정을 읽는 것을 기다리는 시간. 넘으면 모르는 채로 지운다 */
export const containerRevivalTimeoutMs = 5_000

/** 판에서 옮긴 자리를 서버마다 몇 개까지 남기는지. 넘으면 본 지 오래된 것부터 버린다 */
export const containerBoardPlacesMax = 600
/**
 * 바로 꺼진 것을 [지우고 다시 띄우기]의 것으로 두는 시간. 보지 않는 동안 살아나 잘 돌았을 수 있어 이보다 오래된 것은 지우지 않는다
 */
export const containerCrashKeepMs = 30 * 60_000
