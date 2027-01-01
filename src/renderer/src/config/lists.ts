// 목록에서 몇 개를 보이고 몇 개를 한꺼번에 하는지

/** 여러 서버를 가져올 때 동시에 확인하는 수. 늘리면 빨리 끝나지만 연결을 한꺼번에 많이 연다 */
export const batchCheckConcurrency = 3
/** Tailscale 꺼짐 띠에 이름을 적는 서버 수. 나머지는 "외 N대" */
export const tailscaleBandNames = 2
/** 개요의 열린 포트 표를 접어 두는 줄 수 */
export const portsFoldRows = 6
/** 많이 쓰는 프로그램에서 처음 보이는 줄 */
export const programFoldRows = 5
/** "확인할 것"의 말풍선에 적는 줄. 심한 것부터이고 나머지는 "외 N개" */
export const checkTipRows = 5
/** "확인할 것" 카드를 접어 두는 줄 수 */
export const checkFoldRows = 8
/** "확인할 것"의 글에서 마운트 이름이 이보다 길면 가운데를 줄인다 */
export const checkMountShownChars = 40

/** 컨테이너 한 줄에 보이는 포트의 수. 넘으면 "외 2개" */
export const portsShownMax = 3
/** 컨테이너 탭이 이보다 좁으면 고른 것이 전체를 쓴다(px) */
export const containersSplitMinPx = 720
/** 목록에서 ↑↓로 훑을 때 로그가 줄줄이 열리지 않게 이만큼 머물면 연다(ms) */
export const logDwellMs = 300
