// 이 컴퓨터에서 치는(또는 앱이 부르는) 명령. 어느 OS의 것을 쓸지는 여기서만 고른다
import type { Os } from '../../../shared/config/os'
import { knownHostName } from '../../ssh/trust/knownHosts'
import { platform } from '../../system/platform'
import * as linuxKeys from './linux/keys'
import * as linuxTailscale from './linux/tailscale'
import * as macKeys from './mac/keys'
import * as macQuarantine from './mac/quarantine'
import * as macTailscale from './mac/tailscale'
import * as windowsKeys from './windows/keys'
import * as windowsTailscale from './windows/tailscale'

export { STATUS_ARGS } from './common/tailscale'

interface Tailscale {
  candidates(env: Record<string, string | undefined>, join: (...parts: string[]) => string): readonly string[]
  app(env: Record<string, string | undefined>, join: (...parts: string[]) => string): string | null
  upCommand: string | undefined
}

const BY_OS: Record<Os, { keys: typeof windowsKeys; tailscale: Tailscale }> = {
  mac: { keys: macKeys, tailscale: macTailscale },
  linux: { keys: linuxKeys, tailscale: linuxTailscale },
  windows: { keys: windowsKeys, tailscale: windowsTailscale }
}

export const pc = (os: Os = platform().os) => BY_OS[os]

export const lockCommand = (path: string): string | undefined => pc().keys.lockCommand(path)

export const convertCommand = (path: string, extra = ''): string | undefined => pc().keys.convertCommand(path, extra)

export const rewriteTodo = (command: string | undefined): string =>
  `이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 ${command ?? 'ssh-keygen -p -f 파일'} 를 실행해 주세요`

/** 받은 파일에 "인터넷에서 받음" 표시를 붙이는 명령. 맥이 아니면 없다 */
export const markDownloadCommand = (path: string, seconds: number, id: string, os: Os = platform().os): { file: string; args: string[] } | undefined =>
  os === 'mac' ? macQuarantine.markCommand(path, macQuarantine.quarantineValue(seconds, id)) : undefined

/**
 * known_hosts에서 이 주소의 줄을 지우는 명령. 앱이 읽는 파일은 ~/.ssh/known_hosts 하나고 ssh-keygen -R도 거기를 고친다.
 * 셸에 붙여 넣는 글이라 주소에 쓰는 글자만 있을 때 만든다
 */
export function forgetCommand(host: string, port: number, os: Os): string | undefined {
  if (!/^[A-Za-z0-9._:%[\]-]+$/.test(host)) return undefined
  return pc(os).keys.forgetCommand(knownHostName(host, port))
}
