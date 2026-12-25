// 키 파일을 두고 사용자가 터미널에 칠 명령. 앱이 대신 실행하지 않는다
import { printable } from '../../shared/rules/text'
import { platform } from '../system/platform'

/** 셸에 붙여도 경로가 글자 그대로 넘어가게. 안 보이는 글자가 든 경로는 명령을 만들지 않는다 */
function quoted(path: string): string | undefined {
  if (path !== printable(path)) return undefined
  if (platform().os !== 'windows') return `'${path.replaceAll("'", `'\\''`)}'`
  return /["%$`]/.test(path) ? undefined : `"${path}"`
}

/** 다른 사용자가 읽지 못하게. 권한이 없는 OS면 없다 */
export function lockCommand(path: string): string | undefined {
  const target = quoted(path)
  return target && platform().hasFileModes ? `chmod 600 ${target}` : undefined
}

/** OpenSSH 형식으로 바꾼다. ssh-keygen은 권한이 헐거운 파일을 거절해서 chmod가 먼저다 */
export function convertCommand(path: string, extra = ''): string | undefined {
  const target = quoted(path)
  if (!target) return undefined
  const lock = lockCommand(path)
  return `${lock ? `${lock} && ` : ''}ssh-keygen -p ${extra}-f ${target}`
}

export const rewriteTodo = (command: string | undefined): string =>
  `이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 ${command ?? 'ssh-keygen -p -f 파일'} 를 실행해 주세요`
