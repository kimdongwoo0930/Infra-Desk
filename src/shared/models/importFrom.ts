// ssh config에서 읽어 화면에 넘기는 모양

export type ImportAuth =
  /** path는 `~/…`나 절대 경로. 못 쓰는 값이면 적힌 글 그대로 (keyMissing) */
  | { kind: 'key'; path: string }
  /** identityAgent가 없으면 이 PC의 기본 agent. publicKey는 agent에서 고를 키의 공개키 파일 */
  | { kind: 'agent'; identityAgent?: string; publicKey?: string }
  | { kind: 'password' }

/** 추가할 수 없는 이유 */
export interface Blocked {
  reason: 'jump' | 'not-a-server' | 'invalid'
  message: string
}

export interface ImportHost {
  alias: string
  host: string
  port: number
  user: string
  auth: ImportAuth
  /** 적힌 키 파일(공개키 포함)이 없다 */
  keyMissing: boolean
  /** config에 User가 없어서 이 컴퓨터의 사용자 이름을 넣었다 */
  localUser?: boolean
  /** 키 파일을 다른 사용자도 읽을 수 있다. command는 터미널에 칠 것 (앱이 실행하지 않는다) */
  openKey?: { command?: string }
  blocked?: Blocked
}

/** 읽지 않고 넘어간 Include 파일 */
export interface UnreadFile {
  path: string
  reason: FileProblem
  message: string
}

/** denied: 권한이 없음 / unsafe: 다른 사용자가 고칠 수 있음 / not-file: 보통 파일이 아님 / too-large: 크기나 수의 상한 */
export type FileProblem = 'denied' | 'unsafe' | 'not-file' | 'too-large' | 'unreadable'

export interface SshConfigList {
  hosts: ImportHost[]
  /** 따지지 않아서 건너뛴 Match 블록의 조건 이름 (예: 'exec'). 있으면 화면에서 한 줄로 알린다 */
  skippedMatches: string[]
  unread: UnreadFile[]
  /** 이름이 너무 많아서 뒤를 뺐다 */
  truncated: boolean
  /** 쓰지 못하고 버린 줄과 이름의 수 */
  droppedLines: number
  /** 시간이 너무 걸려 뒤는 읽지 못했다 */
  timedOut: boolean
}
