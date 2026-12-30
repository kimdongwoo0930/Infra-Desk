// SSH 연결과 연결 확인이 받아들이는 것과 기다리는 정도. "보안"이 붙은 것은 test/config에 기대값이 따로 있다

/** 보안. 받는 호스트 키 방식. 늘리면 약한 방식의 서버도 받는다. SHA-1을 쓰는 ssh-rsa와 ssh-dss는 없다 */
export const hostKeyAlgorithms = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256'
] as const

/**
 * 보안. 키 교환 방식은 이것만. diffie-hellman-*은 Electron의 암호 라이브러리에서
 * 확인하기 전의 서버가 앱 전체를 몇 초씩 멈추게 할 수 있다
 */
export const kexAlgorithms = [
  'curve25519-sha256',
  'curve25519-sha256@libssh.org',
  'ecdh-sha2-nistp256',
  'ecdh-sha2-nistp384',
  'ecdh-sha2-nistp521'
] as const

/** 보안. 압축은 쓰지 않는다. 늘리면 서버가 압축을 내세워 ssh2 안에서 처리되지 않은 오류를 낼 수 있다 */
export const sshCompression = ['none'] as const

/** 보안. 이보다 짧은 RSA 호스트 키는 받지 않는다(bit). 줄이면 약한 키를 받는다 */
export const rsaHostKeyMinBits = 1024

/** 주소가 여럿일 때 다음 주소를 시도하기까지(ms). 늘리면 첫 주소가 막힌 서버가 느려진다 */
export const connectStaggerMs = 250
/** 서버 인사말을 찾으려고 남겨 두는 뒷부분. 줄이면 긴 안내 뒤의 인사말을 놓칠 수 있다 */
export const greetingPeekMaxChars = 4096

/**
 * 보안. 서버에 아직 보내지 못한 것의 상한(byte). 넘으면 끊는다.
 * 늘리면 서버가 읽지 않고 답만 쌓게 할 때 메모리를 그만큼 더 쓴다. 줄이면 큰 업로드가 끊길 수 있다
 */
export const unsentMaxBytes = 8 * 1024 * 1024
/**
 * 보안. 채널을 열 때 서버가 알리는 "한 번에 받는 크기"의 하한(byte). 이보다 작으면 연결을 끊는다.
 * ssh2는 이 크기로 잘라 보내서 0이면 끝나지 않는 반복에 빠져 앱이 멈추고, 아주 작으면 큰 붙여넣기가 수백만 묶음이 된다.
 * 진짜 서버는 32KiB 안팎이다
 */
export const channelPacketMinBytes = 1024
/** 서버 명령 하나를 기다리는 시간(ms). 늘리면 멈춘 명령을 더 오래 기다린다 */
export const commandTimeoutMs = 10_000
/** 서버 명령의 출력 상한(byte). 넘으면 명령을 실패로 친다 */
export const commandOutputMaxBytes = 64 * 1024
/** 서버 정보의 값 하나(OS 이름, hostname)의 길이. 넘는 글은 자른다 */
export const factValueMaxChars = 64

/** 동시에 진행하는(묻는 중 포함) 연결 확인의 수. 늘리면 한꺼번에 여는 연결이 많아진다 */
export const checksMaxActive = 32
/** 끝난 확인을 몇 개까지 두는지. 넘으면 오래된 것부터 저장에 쓸 수 없다 */
export const checksMaxFinished = 64
/** 끝난 확인을 두는 시간(ms). 지나면 "확인 없이 저장" 전에 다시 확인해야 한다 */
export const checkKeepMs = 10 * 60_000

/** 확인 하나에서 다루는 서버 안내 글의 수. 늘리면 서버가 글을 쏟을 때 앱이 그만큼 바빠진다 */
export const bannersMaxPerCheck = 20
/** 서버 안내 글에서 로그인 주소를 찾는 앞부분의 길이 */
export const bannerReadMaxChars = 16 * 1024
/** 로그인 주소의 길이. 넘으면 열지 않는다 */
export const loginUrlMaxChars = 2048
/** 보안. 열어도 되는 로그인 주소의 사이트. 바꾸면 그 사이트를 브라우저로 연다 */
export const tailscaleLoginOrigin = 'https://login.tailscale.com'
/** 보안. 열어도 되는 경로 모양(check 모드의 /a/영문숫자). 넓히면 기기 추가 같은 화면도 열린다 */
export const tailscaleLoginPath = /^\/a\/[A-Za-z0-9]+$/

/** 답이 없는 신호를 이만큼 보낸 다음 차례에 끊긴 것으로 본다. 2면 끊기기까지 간격의 세 배쯤 걸린다 */
export const keepaliveCountMax = 2
/** 자동 연결을 한꺼번에 몇 대까지 하는지 */
export const autoConnectMax = 8
/** 연결이 이만큼(ms) 유지된 뒤에 끊기면 다시 바로 연결한다. 그보다 빨리 또 끊기면 멈춘다 */
export const stableConnectionMs = 60_000
/** 서버가 끊은 연결은 이 시간(ms) 동안 graceRetryMs마다 다시 해 보고 "응답 없음"으로 정한다. 로그인 정보를 보내지 않은 실패에만 */
export const lostGraceMs = 15_000
/** 로그인하고 이 시간(ms) 안에 끊기면 "연결되자마자" 끊긴 것이다 */
export const dropQuickMs = 5_000
/** 깨어난 뒤 이 시간(ms) 안의 첫 "네트워크가 돌아옴"은 미루지 않는다 */
export const wokeReturnMs = 60_000
/** 추가 중인 서버의 연결을 저장을 기다리며 두는 시간(ms) */
export const addedKeepMs = 30_000
/** 잠에서 깨거나 네트워크가 돌아온 뒤 이 시간(ms) 동안의 실패는 "응답 없음"으로 바꾸지 않는다 */
export const wakeGraceMs = 20_000
/** 그동안 실패하면 이만큼(ms) 뒤에 다시 한다 */
export const graceRetryMs = 3_000
/** 깨어난 뒤 쥔 연결을 살필 때 답을 기다리는 시간(ms). 줄이면 느린 서버의 연결을 끊는다 */
export const wakeProbeMs = 5_000
/** 이 컴퓨터의 네트워크가 있는지 보는 간격(ms) */
export const networkPollMs = 5_000
/** 네트워크가 바뀌거나 돌아와서 다시 살피는 가장 짧은 간격(ms). 줄이면 네트워크가 깜빡이는 곳에서 그만큼 자주 로그인한다 */
export const addressChangeMinMs = 30_000
/** 저절로 하는 연결이 서버 하나에 agentSignWindowMs 동안 agent에 서명을 부탁하는 횟수. 늘리면 1Password의 승인 창이 그만큼 자주 뜬다 */
export const agentSignsMax = 3
export const agentSignWindowMs = 10 * 60_000

/** 서버마다 메모리에 두는 연결 기록의 수 */
export const attemptsKept = 20
