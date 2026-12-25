// 가져오기(~/.ssh/config)의 상한과 "서버가 아닌 곳"

/** 설정 파일 하나의 크기(바이트). 넘으면 읽지 않는다. 줄이면 큰 config를 가져올 수 없다 */
export const configFileMaxBytes = 1024 * 1024
/** Include까지 합쳐 읽는 파일 수. 넘는 파일은 읽지 않고 알린다 */
export const configFilesMax = 64
/** Include까지 합친 크기(바이트). 늘리면 main이 더 오래 붙잡힐 수 있다 */
export const configTotalMaxBytes = 4 * 1024 * 1024
/** Include가 Include를 부르는 깊이. OpenSSH의 값과 같다 */
export const includeDepthMax = 16
/** 이름 하나를 해석하며 Include를 펼치는 횟수. 서로 여러 번 부르는 파일에서 멈춘다 */
export const includeVisitsMax = 256
/** 목록에 담는 서버 이름의 수. 늘리면 해석하는 시간이 늘어난다 */
export const hostsMax = 1000
/** config를 읽고 해석하는 시간의 상한(ms). 넘으면 거기까지만 보여준다. 늘리면 이상한 설정이 main을 더 오래 붙잡는다 */
export const readBudgetMs = 3_000
/** 읽는 동안 이만큼 지날 때마다 다른 일에 차례를 준다. 늘리면 화면의 응답이 더 오래 밀린다 */
export const readTurnMs = 20
/** 줄에서 읽은 값 하나와 표시(%h 등)를 펼친 결과의 길이. 넘으면 못 읽은 값으로 본다. 늘리면 main이 더 오래 붙잡힐 수 있다 */
export const valueMaxChars = 4096
/** 이보다 긴 Host 이름은 뺀다. 주소는 255자까지다 */
export const aliasMaxChars = 255
/** 이보다 긴 Host 무늬는 맞춰 보지 않는다. 긴 이름과 만나면 맞춰 보는 데 오래 걸린다 */
export const patternMaxChars = 1024
/** 이보다 긴 Include 무늬(폴더 하나의 몫)는 펼치지 않는다 */
export const globPatternMaxChars = 1024
/** 서버 하나에 쌓는 IdentityFile의 수 */
export const identityFilesMax = 100

/** git으로만 접속하는 곳. 서버로 추가하지 않는다 */
export const notServerHosts: readonly string[] = [
  'github.com',
  'ssh.github.com',
  'gitlab.com',
  'altssh.gitlab.com',
  'bitbucket.org',
  'altssh.bitbucket.org',
  'ssh.dev.azure.com',
  'vs-ssh.visualstudio.com',
  'source.developers.google.com',
  'codeberg.org',
  'git.sr.ht',
  'hf.co'
]

/** tailscale 명령이 답하기를 기다리는 시간(ms). 보통 수십 ms에 답한다 */
export const tailscaleTimeoutMs = 5_000
/** tailscale 명령의 출력 상한(바이트). 넘으면 읽지 못한 것으로 본다. 줄이면 기기가 많은 tailnet을 읽지 못한다 */
export const tailscaleOutputMaxBytes = 4 * 1024 * 1024
/** 목록에 담는 기기 수 */
export const tailscaleDevicesMax = 500

/**
 * tailscale 실행 파일을 찾는 자리. PATH는 믿지 않는다. 앞의 것부터 있는 것을 쓴다.
 * Windows는 `%ProgramFiles%` 아래의 `Tailscale\tailscale.exe`
 */
export const tailscalePaths = {
  mac: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale'],
  linux: ['/usr/bin/tailscale']
} as const

/** [Tailscale 열기]가 여는 앱. 이 자리의 것만 연다. Windows는 `%ProgramFiles%` 아래 */
export const tailscaleApps = {
  mac: '/Applications/Tailscale.app',
  windows: ['Tailscale', 'tailscale-ipn.exe']
} as const
/** Tailscale이 켜지고 꺼졌는지 네트워크 인터페이스를 살피는 간격(ms) */
export const tailscaleWatchMs = 2_000

/** 보안. 화면에서 되돌려 받을 수 있게 창마다 기억하는 경로(키, agent, 공개키 각각)의 수. 넘는 것은 거절한다 */
export const offeredPathsMax = 1000
