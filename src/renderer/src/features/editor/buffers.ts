// 편집 중인 글은 편집기의 model에만 있다. 여기는 그것에 닿는 문이고 Monaco를 가져오지 않는다.
// 탭을 오가도 남고, 문서를 버릴 때 같이 버린다

export interface Buffer {
  text(): string
  /** 실행 취소로 돌아오면 같은 값이 된다 */
  version(): number
  /** 이 때의 글이 서버에 있는 것 */
  markSaved(version: number): void
  isDirty(): boolean
  /** 줄바꿈이 섞여 있어서 LF로 맞춰 열었고, 아직 저장해도 되는지 묻지 않았다 */
  mixed(): boolean
  agreeMixed(): void
  /** 파일 이름이 바뀌었다. 글과 실행 취소 기록은 그대로 */
  move(key: string): void
  dispose(): void
}

export const buffers = new Map<string, Buffer>()

export function moveBuffer(from: string, to: string): void {
  const buffer = buffers.get(from)
  if (!buffer) return
  buffers.delete(from)
  buffers.set(to, buffer)
  buffer.move(to)
}

export function dropBuffer(key: string): void {
  buffers.get(key)?.dispose()
  buffers.delete(key)
}
