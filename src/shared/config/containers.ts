// 화면과 main이 같이 아는 컨테이너의 수

/** 컨테이너에 셸이 없을 때 셸 글이 남기는 종료 코드 */
export const containerNoShellExit = 244
/** 셸을 열려는데 컨테이너가 없을 때 남기는 종료 코드 */
export const containerGoneExit = 243
/** 확인을 통과한 뒤 잠긴 비밀값을 볼 수 있는 시간 */
export const containerSecretsMs = 5 * 60_000
/** 화면이 갖는 로그 줄 수. 설정의 줄 수(100~5000)보다 작지 않아야 한다 */
export const logKeepLines = 5000
/** 한 줄에서 색칠하는 낱말과 찾은 것의 수. 주소에 ERROR를 되풀이해 넣은 접속 기록으로 화면이 멎지 않게 */
export const logMarksPerLine = 40
/** 찾은 것 전체의 수. 넘으면 새 것부터 이만큼 */
export const logFoundMax = 1000

/** 이미지 이름에 이것이 들어간 컨테이너는 서버에 접속하는 길일 수 있다. 정지하면 다시 켤 길이 없어질 수 있어 늘 묻는다 */
export const accessImages: readonly string[] = ['tailscale', 'cloudflared', 'wireguard', 'zerotier']
