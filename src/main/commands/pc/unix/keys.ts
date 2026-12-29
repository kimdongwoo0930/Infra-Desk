// 맥과 리눅스가 같이 쓰는 키 파일 명령. 사용자가 터미널에 치고 앱이 대신 실행하지 않는다
import { printable } from '../../../../shared/rules/text'
import { typedQuoted } from '../../quote'

/** 셸에 붙여도 경로가 글자 그대로 넘어가게. 안 보이는 글자가 든 경로는 명령을 만들지 않는다 */
const quoted = (path: string): string | undefined => (path === printable(path) ? typedQuoted(path) : undefined)

/** 다른 사용자가 읽지 못하게 */
export function lockCommand(path: string): string | undefined {
  const target = quoted(path)
  return target && `chmod 600 ${target}`
}

/** ~/.ssh/config를 읽지 못했을 때 */
export const lockSshConfig: string | undefined = 'chmod 600 ~/.ssh/config'

/** OpenSSH 형식으로 바꾼다. ssh-keygen은 권한이 헐거운 파일을 거절해서 chmod가 먼저다 */
export function convertCommand(path: string, extra: string): string | undefined {
  const lock = lockCommand(path)
  return lock && `${lock} && ssh-keygen -p ${extra}-f ${quoted(path)}`
}

/** name은 known_hosts에 적는 모양. 부르는 쪽이 셸에 위험한 글자를 걸렀다 */
export const forgetCommand = (name: string): string => `ssh-keygen -R ${name.startsWith('[') ? `'${name}'` : name}`
