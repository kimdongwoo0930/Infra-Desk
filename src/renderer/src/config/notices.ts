// 알림창과 설명 풍선

/** 성공 알림이 떠 있는 시간(ms). 줄이면 읽기 전에 사라질 수 있다 */
export const toastSuccessMs = 4000
/** 되돌릴 것이 있는 알림이 떠 있는 시간(ms). 줄이면 되돌리기 전에 사라진다 */
export const toastUndoMs = 10_000
/** 한 번에 보이는 알림의 수. 늘리면 작업 영역을 더 가린다 */
export const toastMaxVisible = 3
/** 알림 하나의 버튼 수 */
export const toastMaxActions = 2
/** 서버 상태가 이 수 이상 한꺼번에 바뀌면 알림 하나로 묶는다 */
export const noticeBundleFrom = 3
/** 이 시간(ms) 안에 온 상태 변화는 한꺼번에로 친다. 늘리면 알림이 늦게 뜬다 */
export const noticeBundleMs = 300
/** 알림에 넣는 서버 이름의 길이. 넘으면 말줄임표로 줄인다 */
export const noticeNameMaxChars = 24
/** 꺼진 버튼의 이유가 뜨기까지(ms) */
export const tooltipDelayMs = 200
/** 확인하는 중이라는 글을 띄우기까지(ms). 줄이면 금방 끝나는 일에도 글이 깜빡인다 */
export const busyTextDelayMs = 400

/** 서버 편집을 저장한 뒤 이 동안 오는 "다시 연결됐어요"는 띄우지 않는다. 저장했다는 알림이 말한다 */
export const savedHushMs = 10_000

/** 두 줄로 접는 알림 글이 이보다 길면 [전체 보기]를 둔다 */
export const toastClampChars = 70

/** 확인 창의 컨테이너·스택 이름. 이보다 길 때만 가운데를 줄인다 */
export const dialogNameMaxChars = 128
/** 좁은 자리에서 컨테이너·스택 이름이 잘려도 남기는 끝의 글자 수 */
export const nameTailChars = 10
