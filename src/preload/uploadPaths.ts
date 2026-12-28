/**
 * 화면이 준 File에서 이 PC의 경로를 꺼낸다. 화면은 경로를 글로 보낼 수 없다.
 * File이 아닌 것이나 화면이 만든 File(경로가 빈 글)이 하나라도 있으면 빈 목록(main이 거절한다)
 */
export function uploadPaths(files: unknown, pathFor: (file: File) => string): string[] {
  if (!Array.isArray(files)) return []
  const paths: string[] = []
  for (const file of files) {
    let path = ''
    try {
      path = pathFor(file as File)
    } catch {
      // File이 아니다
    }
    if (!path) return []
    paths.push(path)
  }
  return paths
}
