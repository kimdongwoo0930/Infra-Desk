// 컨테이너 셸을 여는 쪽. 번호는 main이 읽어 둔 목록에 있는 것만. sudo 비밀번호는 비밀번호 창에서 받아 기억한 것을
// sudo의 물음 뒤에만 보내고, 터미널에 치게 하지 않는다(컨테이너 안의 프로그램이 같은 물음을 찍을 수 있다)
import { randomBytes } from 'node:crypto'
import type { ClientChannel } from 'ssh2'
import type { Server } from '../../shared/models/server'
import { containerShellAsRoot, containerShellScript } from '../commands/containers/common/exec'
import { openExec } from '../commands/terminal/shell'
import { stdinScriptLine } from '../commands/run'
import type { Admin } from '../ssh/admin/admin'
import { SudoError } from '../ssh/admin/sudo'
import type { VerifiedConnection } from '../ssh/connection/client'
import { terminalOpenTimeoutMs } from '../config/terminal'
import type { ContainersWatch } from './watch'

export type ShellProblem = 'password' | 'gone' | 'stopped' | 'sudo' | 'lost' | 'failed'

export type ContainerShellOpened =
  /** channel은 멈춰 둔 채 준다. 받는 쪽을 붙인 뒤 resume한다 */
  | { channel: ClientChannel }
  /** 이 연결이 채널을 더 받지 않았다 */
  | { refused: true }
  | { problem: ShellProblem }

export interface ContainerShells {
  /** 목록에 있는 컨테이너의 이름 */
  name(serverId: string, containerId: string): string | undefined
  open(server: Server, connection: VerifiedConnection, containerId: string, size: { cols: number; rows: number }, wanted: () => boolean): Promise<ContainerShellOpened>
}

/** 시작 표시 뒤의 글만 남긴 채 멈춰 둔다 */
const held = (channel: ClientChannel, rest: Buffer): ContainerShellOpened => {
  channel.pause()
  if (rest.length) channel.unshift(rest)
  return { channel }
}

/** 표시가 올 때까지의 글(로그인 셸의 말)을 버린다 */
function afterMarker(channel: ClientChannel, marker: string, timeoutMs: number, maxBytes = 64 * 1024): Promise<ContainerShellOpened> {
  return new Promise((resolve) => {
    let seen = Buffer.alloc(0)
    const finish = (result: ContainerShellOpened): void => {
      clearTimeout(timer)
      channel.removeListener('data', onData)
      channel.removeListener('close', onClose)
      resolve(result)
    }
    const fail = (): void => {
      channel.resume()
      channel.close()
      finish({ problem: 'failed' })
    }
    const onData = (data: Buffer): void => {
      seen = Buffer.concat([seen, data])
      const at = seen.indexOf(marker)
      if (at >= 0) {
        const opened = held(channel, seen.subarray(at + marker.length))
        finish(opened)
      } else if (seen.length > maxBytes) fail()
    }
    const onClose = (): void => finish({ problem: 'failed' })
    const timer = setTimeout(fail, timeoutMs)
    channel.on('error', () => {})
    channel.stderr.on('error', () => {})
    channel.stderr.resume()
    channel.on('close', onClose)
    channel.on('data', onData)
  })
}

export function createContainerShells({ watch, admin, timeoutMs = terminalOpenTimeoutMs }: { watch: () => ContainersWatch | undefined; admin: Admin; timeoutMs?: number }): ContainerShells {
  return {
    name: (serverId, containerId) => watch()?.view(serverId).containers?.find((c) => c.id === containerId)?.name,

    async open(server, connection, containerId, size, wanted) {
      const target = await watch()?.shell(server.id, containerId)
      if (!target) return { problem: 'failed' }
      if (target.state === 'gone' || target.state === 'stopped') return { problem: target.state }
      if (target.state === 'denied') return { problem: target.sudo === 'password' ? 'password' : 'sudo' }
      if (target.state === 'failed') return { problem: target.why === 'lost' ? 'lost' : 'failed' }
      if (target.state !== 'ok') return { problem: 'failed' }
      if (!wanted()) return { problem: 'failed' }
      const { path, places, sudo } = target
      let refused = false
      const open = async (line: string): Promise<ClientChannel | 'refused' | 'timeout'> => {
        const channel = await openExec(connection, line, size, timeoutMs)
        if (channel === 'refused') refused = true
        return channel
      }
      if (!sudo) {
        const marker = `infradesk-go-${randomBytes(16).toString('hex')}`
        const channel = await open(stdinScriptLine(containerShellScript(path, target.host, places, containerId, marker).script))
        if (typeof channel === 'string') return channel === 'refused' ? { refused: true } : { problem: 'failed' }
        return afterMarker(channel, marker, timeoutMs)
      }
      try {
        const { channel, rest } = await admin.shell(server, connection, (script) => open(stdinScriptLine(script.script)), (program, marks) => containerShellAsRoot(program, path, places, containerId, marks), wanted)
        return held(channel, rest)
      } catch (error) {
        if (refused) return { refused: true }
        const kind = error instanceof SudoError ? error.kind : 'failed'
        return { problem: kind === 'need-password' || kind === 'wrong' ? 'password' : kind === 'unusable' ? 'sudo' : 'failed' }
      }
    }
  }
}
