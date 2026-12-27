// 이 컴퓨터의 진짜 sshd를 임시 설정, 높은 포트, 임시 호스트 키로 사용자 권한에서 잠깐 띄운다.
// 시스템의 원격 로그인 설정과 ~/.ssh는 건드리지 않는다. sshd가 없으면 건너뛴다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { startCheck } from '../../../src/main/ssh/check/runner'
import { closedPort } from '../../helpers/net'
import { beforeLogin, makeHome, makeKey } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'
import { SSHD } from '../../helpers/sshd'


test('진짜 sshd: 세 종류의 키로 묻고, 신뢰하면 통과하고, 로그인 요청은 가지 않는다', { skip: process.platform === 'win32' || !existsSync(SSHD) }, async (t) => {
  const keys = { ED25519: makeKey('ed25519'), 'ECDSA P-256': makeKey('ecdsa', 256), 'RSA 3072': makeKey('rsa', 3072) }
  for (const [type, key] of Object.entries(keys)) {
    const dir = tempDir()
    const port = await closedPort()
    const config = join(dir, 'sshd_config')
    const log = join(dir, 'log')
    writeFileSync(
      config,
      [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${key.path}`, `PidFile ${join(dir, 'pid')}`, 'UsePAM no', 'StrictModes no', `AuthorizedKeysFile ${join(dir, 'none')}`, 'LogLevel DEBUG3'].join('\n') + '\n'
    )
    const sshd = spawn(SSHD, ['-D', '-f', config, '-E', log], { stdio: 'ignore' })
    const exited = new Promise((resolve) => sshd.once('exit', resolve))
    t.after(() => void sshd.kill())
    // 듣기 시작할 때까지
    for (let i = 0; i < 100; i++) {
      const up = await new Promise((resolve) => {
        const probe = connect(port, '127.0.0.1')
        probe.once('connect', () => resolve(Boolean(probe.destroy()))).once('error', () => resolve(false))
      })
      if (up) break
      await sleep(50)
    }
    const run = startCheck({
      draft: { name: 'sshd', groupId: 'g', host: '127.0.0.1', port, user: 'infradesk-probe-user', auth: { kind: 'password', saved: false }, source: 'manual' },
      steps: beforeLogin(() => makeHome()),
      timeoutSec: 10
    })
    const asking = await run.done
    assert.deepEqual([asking.result, asking.hostKey], ['needs-trust', { type, fingerprint: key.fingerprint }])
    const check = await run.trust()!
    assert.deepEqual([check.steps[2]!.state, check.steps[2]!.detail], ['ok', '확인해 주신 지문과 같아요'])
    await sleep(300)
    sshd.kill()
    await exited
    const seen = readFileSync(log, 'utf8')
    // 서명까지 확인한 두 번째 연결은 새 키(NEWKEYS)와 서비스 요청까지 갔다
    assert.match(seen, /SSH2_MSG_NEWKEYS received/)
    assert.doesNotMatch(seen, /userauth-request|infradesk-probe-user/, type)
  }
})
