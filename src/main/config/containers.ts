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
/** 컨테이너 하나의 포트 줄 수(이어진 번호는 한 줄) */
export const containerPortsMax = 64
