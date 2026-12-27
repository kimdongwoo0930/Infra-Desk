export { scrollbackLines } from '../../../shared/config/terminal'
/** 글자 높이에 곱하는 줄 간격. 13px에서 20px쯤(tokens의 terminal) */
export const terminalLineHeight = 1.15
/** 한글은 JetBrains Mono에 없어서 뒤의 글꼴로 그린다. 그 글꼴의 크기(size-adjust)는 styles/index.css.
 * 화면 글꼴(IBM Plex Sans KR)은 뒤에 두지 않는다. ▽△● 같은 한 칸짜리 기호를 1.7칸 폭으로 그려 옆 글자에 겹친다 */
export const terminalFontFamily = '"JetBrains Mono", "InfraDesk Terminal Hangul", monospace'

/** 단축키로 글자 크기를 바꾼 뒤 알림을 보이는 시간(ms) */
export const fontNoticeMs = 2000

/** 마우스를 받는 프로그램에서 이만큼(px) 끌면 고르려던 것으로 보고 방법을 알린다 */
export const selectHintDragPx = 8

/** 위 줄의 "연결 N분째"를 다시 적는 간격(ms) */
export const connectedForTick = 15_000

/** 서버가 "이만큼 되풀이"라고 보낸 값의 상한. 화면보다 큰 값은 화면 크기까지만 한다 */
export const serverRepeatMax = 1000
/** 글자 한 칸에 붙여 담는 길이(UTF-16). 긴 이모지가 14쯤, 한글 자모 조합이 3 */
export const cellTextMax = 32

/**
 * WebGL의 글자 그림판은 (글자, 글자색, 바탕색)마다 담고 비우지 않는다. 색이 계속 바뀌는 글이면 GPU 메모리가 몇 GB가 된다.
 * 이 폭(px)의 그림판이 생기면 그리기를 새로 만들고, 아래 시간(ms) 안에 또 생기면 그 터미널은 DOM으로 그린다
 */
export const gpuAtlasMaxPx = 2048
export const gpuAtlasAgainMs = 30_000

/** 설치를 입력한 뒤 이만큼(ms) 지나도 tmux가 안 보이면 띠에 [다시 설치]를 낸다. 확인은 그 뒤에도 main이 계속한다 */
export const tmuxInstallSlowMs = 30_000
