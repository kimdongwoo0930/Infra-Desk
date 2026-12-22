export interface ReleaseNote {
  version: string
  date: string
  items: string[]
}

export interface AppInfo {
  version: string
  releaseNotes: ReleaseNote[]
}
