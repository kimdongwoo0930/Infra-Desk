// ssh-agent를 화면에 적는 이름. 1Password인지는 main의 글과 화면이 여기서만 본다
import { shown } from './text'

/** 맥의 1Password 소켓은 `~/Library/Group Containers/2BUA8C4S2C.com.1password/…`에 있다 */
export const isOnePassword = (path: string): boolean => /1password|2bua8c4s2c/i.test(path)

/** 공개키 파일의 이름에서 .pub를 뺀 것 */
const keyName = (path: string): string => path.split(/[\\/]/).pop()!.replace(/\.pub$/i, '')

/** 'ssh-agent', 'ssh-agent · 1Password · oci' */
export function agentLabel({ identityAgent, publicKey }: { identityAgent?: string; publicKey?: string }): string {
  const which = identityAgent && (isOnePassword(identityAgent) ? '1Password' : shown(identityAgent))
  return ['ssh-agent', which, publicKey && shown(keyName(publicKey))].filter(Boolean).join(' · ')
}
