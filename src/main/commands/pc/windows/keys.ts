// Windows의 키 파일 명령. 사용자가 터미널에 치고 앱이 대신 실행하지 않는다
import { printable } from '../../../../shared/rules/text'

/** cmd.exe와 PowerShell에 붙여도 글자 그대로인 경로만 */
const quoted = (path: string): string | undefined => (path === printable(path) && !/["%$`]/.test(path) ? `"${path}"` : undefined)

/** 권한 비트가 없어서 chmod에 해당하는 명령이 없다 */
export const lockCommand = (_path: string): string | undefined => undefined
export const lockSshConfig: string | undefined = undefined

export function convertCommand(path: string, extra: string): string | undefined {
  const target = quoted(path)
  return target && `ssh-keygen -p ${extra}-f ${target}`
}

/** cmd.exe는 작은따옴표를 글자로 본다 */
export const forgetCommand = (name: string): string => `ssh-keygen -R ${name.startsWith('[') ? `"${name}"` : name}`
