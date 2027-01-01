// docker 글의 답에서 우리 표시 사이의 줄. 끝 표시가 없으면 끝까지 오지 않은 것
import { BEGIN, END } from '../../commands/containers/common/frame'

export function body(stdout: string): string[] | undefined {
  const lines = stdout.split('\n')
  const from = lines.indexOf(BEGIN)
  const to = lines.indexOf(END, from + 1)
  return from < 0 || to < 0 ? undefined : lines.slice(from + 1, to)
}
