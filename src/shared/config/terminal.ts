// 화면과 main이 같이 쓰는 터미널의 값

/** 위로 올려 볼 수 있는 줄 수. tmux에 다시 붙을 때 채우는 줄 수도 같다 */
export const scrollbackLines = 5000

/** 이어 보기에 쓰는 가장 낮은 tmux 판 [큰 수, 작은 수]. 낮으면 일반 셸 */
export const tmuxMinVersion = [3, 0] as const
/** 탭 번호의 상한. 파일과 화면에서 온 값을 거른다 */
export const terminalTabNoMax = 999_999
