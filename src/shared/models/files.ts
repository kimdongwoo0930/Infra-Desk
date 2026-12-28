export interface FileEntry {
  name: string
  path: string
  kind: 'dir' | 'file' | 'link'
  size: number
  modifiedAt: number
  /** 종류와 권한 비트 (st_mode). 서버가 주지 않았으면 0 */
  mode: number
  uid: number
  gid: number
  /** 링크가 가리키는 것. 없으면 모른다(권한 없음, 상한을 넘음) */
  linkTo?: 'dir' | 'file' | 'broken'
  /** 이름이 UTF-8이 아니라서 이 경로로는 열 수 없다 */
  unopenable?: true
}

export interface FileList {
  /** 읽은 폴더. 겹친 /와 . ..을 정리한 경로 */
  path: string
  entries: FileEntry[]
  /** 너무 많아서 앞의 것만 담았다 */
  truncated: boolean
}
