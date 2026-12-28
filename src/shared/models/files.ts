export interface FileEntry {
  name: string
  path: string
  /** other는 FIFO, 장치, 소켓. 열 수 없다 */
  kind: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number
  /** 종류와 권한 비트 (st_mode). 서버가 주지 않았으면 0 */
  mode: number
  uid: number
  gid: number
  /** 링크가 가리키는 것. 없으면 모른다(권한 없음, 상한을 넘음) */
  linkTo?: 'dir' | 'file' | 'other' | 'broken'
  /** 이름이 UTF-8이 아니라서 이 경로로는 열 수 없다 */
  unopenable?: true
}

export interface FileList {
  /** 읽은 폴더. 겹친 /와 . ..을 정리한 경로 */
  path: string
  entries: FileEntry[]
  /** 너무 많아서 앞의 것만 담았다 */
  truncated: boolean
  /** 관리자 권한으로 읽었다 */
  admin?: true
}

export type LineEnding = 'lf' | 'crlf' | 'mixed'

/** 읽은 파일. 큰 파일은 앞뒤만 담는다 */
export interface OpenedFile {
  /** main이 기억하는 읽은 때의 번호 */
  ticket: number
  /** 서버의 파일 크기(byte) */
  size: number
  /** 종류와 권한 비트. 서버가 주지 않았으면 0 */
  mode: number
  /** 서버가 주지 않았으면 없다 */
  uid?: number
  /** 링크를 거치면 저장되는 진짜 경로. 같으면 없다 */
  realPath?: string
  /** 관리자 권한으로 읽었다 */
  admin?: true
  bom: boolean
  eol: LineEnding
  content:
    | { kind: 'whole'; text: string }
    /** skipped: 가운데에서 불러오지 않은 byte 수. 0이면 뒤가 없다(크기를 알 수 없는 파일의 앞부분) */
    | { kind: 'ends'; head: string; tail: string; skipped: number }
}

/** 저장해 본 결과. 실패는 Result의 글로 */
export type SaveOutcome =
  | { kind: 'saved'; ticket: number; size: number; mode: number; uid?: number }
  /** 연 뒤에 서버에서 바뀌었다. 이 ticket으로 다시 저장하면 지금 본 내용을 덮어쓴다 */
  | { kind: 'conflict'; ticket: number; changedAt: number; current: { text: string } | { why: 'not-text' | 'too-big' } }
  /** 서버에서 파일이 없어졌다. 이 ticket으로 다시 저장하면 새로 만든다 */
  | { kind: 'gone'; ticket: number }

/** 연 뒤에 서버의 파일이 어떤지. 크기와 고친 때만 본 것 */
export type FileState = 'same' | 'changed' | 'gone'

/** 관리자 권한의 창을 띄우기 전에 묻는 것 */
export interface SudoAsks {
  /** sudo 비밀번호를 받아야 한다 */
  password: boolean
  /** 이 파일의 저장을 조금 전에 확인했다 */
  confirmed: boolean
}

export type ItemKind = 'file' | 'dir' | 'link' | 'other'

/** 만들거나 이름을 바꾼 것. 링크를 거친 폴더였으면 real은 진짜 자리다 */
export interface Renamed {
  from: string
  to: string
  realFrom: string
  realTo: string
}

export interface RemoveItem {
  path: string
  kind: ItemKind
}

/** 지우기 전에 본 것. ticket으로만, 한 번만 지운다 */
export interface RemoveLook {
  ticket: number
  items: RemoveItem[]
  /** 관리자 권한으로 지운다 */
  admin?: true
}

/** 고른 폴더들 안의 합. 다 세지 못했으면 over(더 있다) 또는 unknown */
export interface RemoveCount {
  files: number
  bytes: number
  over?: true
  unknown?: true
  /** 살펴본 항목의 차례대로. 합계가 아니라 항목마다 */
  each?: Omit<RemoveCount, 'each'>[]
}

export interface Removed {
  removed: string[]
  /** 지우지 못한 것과 까닭 */
  failed: { path: string; message: string }[]
}

export interface PasteInfo {
  kind: ItemKind
  size: number
  modifiedAt: number
}

/** 붙여넣기 전에 본 것 하나 */
export interface PasteLook {
  source: string
  name: string
  from: PasteInfo
  /** 붙일 폴더에 같은 이름이 있으면 그것 */
  to?: PasteInfo
  /** 같은 폴더거나 같은 파일이라 묻지 않고 새 이름으로 붙인다 */
  same: boolean
}

/** new: 같은 이름이 있으면 실패, rename: 새 이름으로, overwrite: 파일 위에 파일 */
export type PasteMode = 'new' | 'rename' | 'overwrite'
