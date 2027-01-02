// 화면과 안쪽이 같이 쓰는 길이와 범위

/** 서버, 그룹, 키 이름의 길이. 늘리면 더 긴 이름을 받고 목록에서는 잘려 보인다 */
export const nameMaxChars = 64
/** 서버 주소의 길이(DNS 이름의 상한). 줄이면 긴 이름의 서버를 추가할 수 없다 */
export const hostMaxChars = 253
/** 로그인 사용자 이름의 길이. 줄이면 긴 사용자 이름을 받지 않는다 */
export const userMaxChars = 64
/** 비밀번호와 키 암호의 길이. 줄이면 긴 암호를 받지 않는다 */
export const secretMaxChars = 1024
/** sudo 비밀번호의 길이(글자). 넘으면 창에서 알리고 보내지 않는다 */
export const sudoPasswordMaxChars = 1024
/** 파일과 폴더 경로의 길이. 줄이면 깊은 곳의 키 파일과 다운로드 폴더를 받지 않는다 */
export const pathMaxChars = 1024
/** 화면에서 온 글과 저장 파일의 글 한 칸의 길이. 넘는 값은 거절하거나 버린다 */
export const textMaxChars = 4096
/** 앱이 클립보드에 쓰는 글의 길이. 넘으면 복사하지 않는다 */
export const copyMaxChars = 4096
/** 새로 만들거나 바꾸는 파일 이름의 길이(byte, 대부분의 파일 시스템의 상한) */
export const fileNameInputMaxBytes = 255
/** 한 번에 지우거나 복사할 수 있는 항목 수. 늘리면 한 번에 더 고르지만 서버에 그만큼 오래 묻는다 */
export const fileSelectionMax = 500
/** 지우기 전에 폴더 안을 세는 파일 수의 끝. 넘으면 'N개 넘음' */
export const removeCountMax = 10_000
/** 포트 번호의 가장 작은 값. SSH 포트로 받는 범위의 아래 끝 */
export const portMin = 1
/** 포트 번호의 가장 큰 값. TCP가 정한 값이라 늘릴 수 없다 */
export const portMax = 65535
/** 화면이 보내는 번호(id)의 길이. 우리가 만든 번호는 UUID라 넉넉하다. 줄여서 36보다 작아지면 요청을 모두 거절한다 */
export const idMaxChars = 128
/** 화면에서 주소를 보일 때 적지 않는 포트 */
export const sshDefaultPort = 22
/** 화면이 보내는 서버 파일 경로의 길이(byte, 리눅스의 PATH_MAX). 줄이면 깊은 곳의 폴더를 열 수 없다 */
export const serverPathMaxBytes = 4096

/** 서버 하나에 열어 두는 파일 탭 수. 늘리면 화면이 붙들고 있는 파일 내용이 그만큼 늘 수 있다 */
export const fileTabsMax = 20
/** 껐다 켤 때 돌려놓으려고 서버 하나에 적어 두는 펼친 폴더 수. 늘리면 더 많이 돌아오지만 켠 뒤에 그만큼 서버에 묻는다 */
export const treeExpandedMax = 200

/** 파일 여는 것이 이보다(ms) 오래 걸리면 받은 양을 보인다. 줄이면 빠른 서버에서도 글이 번쩍인다 */
export const fileProgressAfterMs = 1000
/** 받은 양을 다시 묻는 간격(ms). 줄이면 글이 더 자주 바뀐다 */
export const fileProgressEveryMs = 500

/** 이보다 긴 줄은 글자색을 입히지 않는다. 긴 줄에서 화면이 멈추는 문법이 있다(Markdown) */
export const editorColorLineMaxChars = 1000

/**
 * html, xml은 이보다 긴 줄이 있으면 글자색 없는 글(plaintext)로 연다. Enter를 칠 때의 들여쓰기 규칙이 긴 줄에서
 * 화면을 멈춘다(10만 자에 6초)
 */
export const editorMarkupLineMaxChars = 10_000

/** 파일을 그린 뒤 이만큼 화면이 살아 있으면 "여는 중에 멈췄을 수 있음" 표시를 지운다 */
export const fileOpenSettleMs = 2000

/** 적어 두는 "여는 중" 표시의 수 */
export const openingMax = 100

/** 추천 목록: 뜨기 시작하는 글자 수, 파일에서 모으는 낱말의 수, 커서 둘레에서 훑는 글자 수 */
export const completionLimits = { min: 2, max: 2000, scanChars: 200_000 }
/** 치고 있는 낱말을 찾느라 커서 앞에서 보는 글자 수. 늘리면 아주 긴 줄에서 칠 때마다 느려진다 */
export const typedWordLookChars = 200

/** 파일 탭으로 돌아올 때 서버의 파일이 바뀌었는지 다시 보는 최소 간격 */
export const fileCheckEveryMs = 3000

/** 다툼 창에 보이는 바뀐 곳: 줄 수, 한 줄의 글자 수, 줄을 맞춰 보는 차이의 상한 */
export const fileDiffLimits = { lines: 8, chars: 200, edits: 500 }

/** 맞은 sudo 비밀번호를 마지막으로 쓴 뒤 기억하는 시간 */
export const adminIdleMs = 15 * 60_000

/** 계속 쓰고 있어도 비밀번호를 받은 때부터 이 시간이 지나면 지우고 다시 묻는다. 도는 저장은 끝까지 한다 */
export const adminMaxMs = 60 * 60_000

/** 관리자 권한 저장의 창을 저장할 때마다 띄운다. false면 확인한 파일은 그때부터 adminIdleMs 동안 묻지 않는다 */
export const adminSaveAsksEachTime: boolean = false

/** [띄우기]의 칸에서 받는 수와 길이 */
export const runPortsMax = 64
export const runMountsMax = 32
/** 환경변수 이름의 길이. 이보다 긴 것은 값을 이름 칸에 넣은 것이기 쉽다 */
export const runEnvNameMaxChars = 64
export const runEnvMax = 200
export const runEnvValueMaxChars = 4000
export const runNetworksMax = 8
export const runCommandMaxChars = 4000
export const runNameMaxChars = 128
