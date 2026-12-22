export interface FileEntry {
  name: string
  path: string
  kind: 'dir' | 'file' | 'link'
  size: number
  modifiedAt: number
}
