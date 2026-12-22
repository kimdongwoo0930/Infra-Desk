export interface ReleaseNote {
  version: string
  date: string
  items: string[]
}

export interface AppInfo {
  version: string
  releaseNotes: ReleaseNote[]
  /** 마지막으로 새 버전을 확인한 시각. 확인한 적이 없으면 null */
  lastCheckedAt: number | null
}

export interface UpdateCheck {
  isLatest: boolean
  checkedAt: number
}

/** 이 PC에 쌓였거나 저장된 양. 비밀값 자체는 담지 않는다 */
export interface DataUsage {
  monitoringBytes: number
  commandCount: number
  passwordCount: number
  passphraseCount: number
  /** 읽지 못해 옮겨 둔 비밀값 파일 */
  secretCopies?: number
  /** 비밀값 파일을 읽지 못해서 개수를 모른다 */
  secretsUnknown?: boolean
}

/** 저장한 것을 읽거나 쓰지 못했을 때 화면에 알리는 글 */
export interface Problem {
  title: string
  body: string
}
