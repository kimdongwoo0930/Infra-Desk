// 시험용 진짜 sshd(SFTP). 임시 설정·키·폴더, 127.0.0.1, 사용자 권한
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { closedPort } from './net'
import { NO_PENALTIES, SSHD } from './sshd'
import { makeKey } from './ssh-practice'
import { tempDir } from './temp'

export const skipSshd = process.platform === 'win32' || !existsSync(SSHD)

/** 앞의 것이 이긴다. subsystem은 sftp를 주는 것, path는 명령의 PATH, lines는 sshd_config에 더할 줄 */
export interface PracticeOptions {
  subsystem?: (dir: string) => string
  path?: (dir: string) => string
  lines?: string[]
  /** 접속한 계정의 HOME. 없으면 sshd를 둔 폴더 */
  home?: string
}

export async function practiceSshd(t: TestContext, { subsystem, path, lines = [], home }: PracticeOptions = {}) {
  const host = makeKey()
  const key = makeKey()
  const dir = tempDir()
  const port = await closedPort()
  const config = join(dir, 'sshd_config')
  writeFileSync(join(dir, 'authorized_keys'), `${key.line}\n`, { mode: 0o600 })
  writeFileSync(
    config,
    [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${host.path}`, `PidFile ${join(dir, 'pid')}`, 'UsePAM no', 'StrictModes no', `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`, `Subsystem sftp ${subsystem?.(dir) ?? 'internal-sftp'}`, `SetEnv HOME=${home ?? dir} ZDOTDIR=${home ?? dir}${path ? ` PATH=${path(dir)}` : ''}`, ...lines, ...NO_PENALTIES].join('\n') + '\n'
  )
  const child = spawn(SSHD, ['-D', '-f', config, '-E', join(dir, 'log')], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  let up = false
  for (let i = 0; i < 200 && !up; i++) {
    up = await new Promise<boolean>((resolve) => {
      const probe = connect(port, '127.0.0.1')
      probe.once('connect', () => resolve(Boolean(probe.destroy()))).once('error', () => resolve(false))
    })
    if (!up) await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.ok(up, 'sshd가 뜨지 않았어요')
  return { port, host, key, dir }
}
