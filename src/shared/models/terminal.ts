// 터미널에서 main, preload, 화면이 같이 쓰는 모양
import type { ServerStatus } from './status'

export interface TerminalSize {
  cols: number
  rows: number
}

/** user와 host는 열 때의 것. 서버를 편집해도 열린 터미널에는 그대로다 */
export interface TerminalInfo {
  id: string
  user: string
  host: string
}

/**
 * tmux: 끊겨도 서버에 셸이 남는다. resumed는 남아 있던 셸에 이어 붙은 것(화면을 비우고 다시 채운다).
 * shell: 일반 셸. why는 꺼 둠 / 서버에 없음 / 옛 판 / tmux로 열지 못함
 */
export type TerminalMode = { kind: 'tmux'; resumed: boolean } | { kind: 'box' } | { kind: 'shell'; why: 'off' | 'missing' | 'old' | 'failed'; install?: TmuxInstall }

export type PackageManager = 'apt' | 'dnf' | 'yum' | 'apk' | 'brew'

/**
 * tmux가 없는 서버에서 설치를 권할 수 있는지. command는 main이 정해 둔 표에서 고른 것이다.
 * manager: 설치 관리자가 없음 / sudo: root도 아니고 sudo도 없음 / distro: 설치해도 3.0보다 낮음
 */
export type TmuxInstall = { ok: true; manager: PackageManager; command: string } | { ok: false; why: 'manager' | 'sudo' | 'distro' }

/** 설치를 입력한 뒤에 알게 된 것. old는 설치한 것이 3.0보다 낮음 */
export type InstallResult = 'ready' | 'old'

export type TerminalStart =
  | { ok: true; mode: TerminalMode }
  /** status는 연결하지 못한 까닭. 개요와 같은 글을 보인다. 없으면 까닭을 모른다 */
  | { ok: false; reason: 'connect'; status?: ServerStatus }
  /** 서버가 셸을 주지 않음 / 여는 동안 닫음 / 모르는 번호 */
  | { ok: false; reason: 'refused' | 'cancelled' | 'unknown' }
  /** 컨테이너 셸: 관리자 비밀번호가 필요하다 */
  | { ok: false; reason: 'password' }
  /** 컨테이너 셸을 열지 못한 까닭 */
  /** gone: 그 컨테이너가 없어서 다시 열 것이 없다 */
  | { ok: false; reason: 'box'; message: string; gone?: true }

/** exit는 셸이 끝남(code는 서버가 알려줄 때만), lost는 연결이 끊김, removed는 서버를 목록에서 지움 */
export interface TerminalEnd {
  reason: 'exit' | 'lost' | 'removed'
  at: number
  code?: number
}

/**
 * mode: 어떻게 열렸는지. 그 셸의 첫 글보다 먼저 온다.
 * refill: 이어지는 data가 화면을 비우고 처음부터 다시 채운다 (다시 붙음, 밀린 출력을 건너뜀).
 * untyped: 새 셸에 넣기로 한 명령을 넣지 않았다. command는 사용자가 복사해 직접 붙여넣어도 되는 것일 때만
 */
export type TerminalEvent =
  | { id: string; type: 'mode'; mode: TerminalMode }
  | { id: string; type: 'data'; data: Uint8Array }
  | { id: string; type: 'refill' }
  | { id: string; type: 'install'; result: InstallResult }
  | { id: string; type: 'untyped'; command?: string }
  | ({ id: string; type: 'end' } & TerminalEnd)

/** 서버에 남아 아직 돌고 있는 터미널의 알림. 세션 이름은 화면에 주지 않고 main이 만든 번호만 준다 */
export interface LeftoverNotice {
  id: string
  serverId: string
  /** keys: 세션마다 하나. 열 때 create에 준다. 앞의 것이 가장 최근에 출력이 있었다 */
  keys: string[]
  /** keys와 같은 차례의 프로그램 이름 */
  programs: string[]
  /** 가장 최근 것이 마지막으로 출력한 때 */
  lastOutputAt: number
}

/** 셸이 내는 것을 받는 쪽 */
export interface TerminalSink {
  /** 다 그리면 drawn을 부른다. 안 부르면 밀려서 셸이 멈춘다 */
  data(chunk: string | Uint8Array, drawn: () => void): void
  end(end: TerminalEnd): void
  mode?(mode: TerminalMode): void
  /** 이어지는 data가 화면을 비우고 다시 채운다. 비우는 글은 data에 들어 있다 */
  refill?(): void
  install?(result: InstallResult): void
  /** 넣기로 한 명령을 넣지 못했다. 그 셸이 묶음을 받는다고 알리지 않았다 */
  untyped?(command?: string): void
}

/** 터미널 탭 하나와 셸 사이의 통로. 화면은 상대가 SSH인지 연습용 셸인지 모른다 */
export interface TerminalChannel {
  /** 셸을 연다. 여는 중이거나 열려 있으면 받는 쪽만 바꾸고 같은 답. 끝났거나 열지 못한 뒤에 부르면 다시 연다 */
  open(size: TerminalSize, sink: TerminalSink): Promise<TerminalStart>
  /** 사용자가 친 것을 셸로. 너무 길어 받지 않았으면 false */
  send(data: string): Promise<boolean>
  resize(size: TerminalSize): void
  /** [화면 지우기]. 서버에 남는 셸의 기록을 지운다 */
  clear(): void
  /** tmux 설치 명령을 이 셸에 입력한다. 명령은 main이 정한다. 입력하지 못했으면 false */
  install(): Promise<boolean>
  /** 지금 셸을 닫고 같은 탭에서 새로 연다. 다음 open이 한다 */
  reopen(): void
  /** 사용자가 탭을 닫음. 서버에 남는 셸도 끝낸다 */
  close(): void
}
