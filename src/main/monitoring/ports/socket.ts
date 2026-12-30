// 듣고 있는 소켓 하나와, 그것을 연 프로그램

export interface Listening {
  port: number
  address: string
  uid?: number
  /** 리눅스만. 0은 커널이 연 것 */
  inode?: number
  /** 맥은 목록과 같이 온다 */
  pid?: number
}

export interface Program {
  name: string
  /** systemd 유닛 */
  unit?: string
}
