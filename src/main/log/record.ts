// 명령 기록 한 줄의 모양. 출력, 입력, 오류 글은 담을 칸이 없다
import type { Requester, Risk } from '../commands/run'

/** 어느 서버에 보냈는지. 추가 중인 서버는 id가 없다 */
export interface LogTarget {
  id?: string
  /** 그때의 이름. 없으면 주소 */
  name: string
}

export interface CommandEntry {
  server: LogTarget
  requester: Requester
  risk: Risk
  /** 사람이 읽는 짧은 이름 */
  label: string
  /** 서버에 보낸 글. 코드에 적힌 글과, 파일 명령에는 그 경로(8진수로 바꾸기 전의 글) */
  command: string
  result: 'ok' | 'refused' | 'lost' | 'too-big' | 'timeout' | 'cancelled'
  /** result가 ok일 때. 서버가 알려주지 않으면 null */
  exit?: number | null
  ms: number
}

/** 명령을 보내는 쪽이 기록을 남기는 곳. 실패해도 던지지 않는다 */
export interface Recorder {
  record(entry: CommandEntry): void
}
