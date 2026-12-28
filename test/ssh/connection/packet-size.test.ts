// 서버가 "한 번에 받는 크기"를 0이나 아주 작게 알리는 것. 막지 못하면 ssh2가 끝나지 않는 반복에 빠져
// 시험의 시간 제한도 듣지 않으므로, 따로 띄운 프로세스에서 돌리고 바깥에서 시간을 잰다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import type ssh2 from 'ssh2'
import { code, filesAt, listing, ok, sftpServer } from '../../helpers/files'
import { until } from '../../helpers/pool'
import { OWNER, screen, shellServer } from '../../helpers/terminal'

const CHILD = 'INFRADESK_PACKET_CHILD'

/** 서버가 채널을 받으며 알리는 크기를 size로 바꾼다 */
const announce = (size: number) => (connection: ssh2.Connection): void => {
  const protocol = (connection as unknown as { _protocol: { channelOpenConfirm: (...args: number[]) => void } })._protocol
  const confirm = protocol.channelOpenConfirm.bind(protocol)
  protocol.channelOpenConfirm = (remote, local, window) => confirm(remote!, local!, window!, size)
}

/** 이벤트 루프가 살아 있으면 타이머가 계속 센다 */
function heartbeat() {
  let beats = 0
  const timer = setInterval(() => beats++, 10)
  return { stop: () => clearInterval(timer), beats: () => beats }
}

if (!process.env[CHILD]) {
  test('서버가 알리는 채널 묶음 크기가 작아도 앱이 멈추지 않는다 (따로 띄운 프로세스)', () => {
    const env: NodeJS.ProcessEnv = { ...process.env, [CHILD]: '1' }
    delete env['NODE_TEST_CONTEXT']
    // --import는 주소를 받는다. Windows의 절대 경로(D:\\…)는 ERR_UNSUPPORTED_ESM_URL_SCHEME
    const register = new URL('../../helpers/register.mjs', import.meta.url).href
    const ran = spawnSync(process.execPath, ['--import', register, '--test', '--test-force-exit', '--test-reporter=spec', fileURLToPath(import.meta.url)], {
      env,
      encoding: 'utf8',
      timeout: 30_000,
      killSignal: 'SIGKILL'
    })
    assert.equal(ran.signal, null, `시간 안에 끝나지 않았어요 (앱이 멈춘 것)\n${ran.stdout}`)
    assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  })
} else {
  for (const size of [0, 1, 1023]) {
    test(`크기 ${size}: 터미널 연결을 끊고, 거듭 로그인하지 않는다`, async (t) => {
      const ssh = await shellServer(t, {}, { onConnection: announce(size) })
      const s = screen(t, [ssh.port], { enabled: false })
      const saved = await s.add(ssh.port)
      const heart = heartbeat()
      const { id } = s.terminals.create(OWNER, saved.id, 80, 24)!
      const started = await s.terminals.start(OWNER, id)
      // 막지 못하면 첫 글자를 보내는 데서 끝없이 돈다
      if (started.ok) s.terminals.write(OWNER, id, 'x')
      assert.equal(started.ok, false)
      await sleep(300)
      heart.stop()
      assert.ok(heart.beats() > 10)
      assert.equal(ssh.logins(), 1)
      await until(() => ssh.sockets.size === 0, '연결이 닫힘')
    })

    test(`크기 ${size}: 파일 연결을 끊는다`, async (t) => {
      // SFTP는 첫 인사를 보내는 데서 돈다
      const ssh = await sftpServer(t, { sftp: listing([[]]) }, { onConnection: announce(size) })
      const { files, saved } = await filesAt(t, ssh.port)
      assert.notEqual(code(await files.list(saved.id, '/srv')), 'ok')
      await sleep(300)
      assert.equal(ssh.logins(), 1)
      await until(() => ssh.sockets.size === 0, '연결이 닫힘')
    })

    test(`크기 ${size}: 조회 연결이 쉬지 않고 다시 매달리지 않는다`, async (t) => {
      const ssh = await shellServer(t, { exec: (_command, channel) => void channel.end() }, { onConnection: announce(size) })
      const s = screen(t, [ssh.port])
      const saved = await s.add(ssh.port)
      s.pool.start()
      const heart = heartbeat()
      await sleep(1500)
      heart.stop()
      assert.ok(heart.beats() > 50)
      t.diagnostic(`1.5초 동안 로그인 ${ssh.logins()}번, 상태 ${JSON.stringify(s.status(saved.id))}`)
      assert.ok(ssh.logins() <= 3, `로그인 ${ssh.logins()}번`)
    })
  }

  test('크기 1024: 터미널에 큰 글을 넣어도 다 가고, 파일 목록도 온다', async (t) => {
    let received = 0
    const ssh = await shellServer(t, { run: ({ channel }) => void channel.on('data', (data: Buffer) => (received += data.length)) }, { onConnection: announce(1024) })
    const s = screen(t, [ssh.port], { enabled: false })
    const saved = await s.add(ssh.port)
    const id = await s.open(saved.id)
    const heart = heartbeat()
    s.terminals.write(OWNER, id, 'x'.repeat(1024 * 1024))
    await until(() => received >= 1024 * 1024, `서버가 받은 ${received}`, 15_000)
    heart.stop()
    assert.ok(heart.beats() > 0)
  })

  test('크기 1024: 파일 목록이 온다', async (t) => {
    const ssh = await sftpServer(t, { sftp: listing([[]]) }, { onConnection: announce(1024) })
    const { files, saved } = await filesAt(t, ssh.port)
    assert.equal(ok(await files.list(saved.id, '/srv')).entries.length, 0)
  })
}
