// 지우고 옮기고 베끼는 시험의 서버. 연습용 sshd는 사용자의 계정으로 돌아서, 명령이 한 번 틀리면 진짜 파일이 지워진다.
// 맥에서는 모든 세션(명령, 셸, sftp-server)을 sandbox-exec로 감싸 상자(임시 폴더) 밖에 쓰지 못하게 하고,
// 시작할 때마다 상자 밖의 견본을 지워 보아 살아 있는지 확인한다. sshd를 통째로 감싸면 sshd 자신의 sandbox가 실패해서
// ForceCommand로 감싼다. 다른 OS에서는 버려지는 컴퓨터(CI)에서만 돈다
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { practiceSshd, skipSshd } from './sftp-sshd'
import { tempDir } from './temp'

const SANDBOX = '/usr/bin/sandbox-exec'
const mac = process.platform === 'darwin'

export const skipBoxed = skipSshd || (mac ? !existsSync(SANDBOX) : process.env['CI'] !== 'true')

/** 앱의 저장이 /tmp에 두는 임시 파일. 상자 밖에서 쓰기를 여는 것은 이것과 /dev/null, 이미 연 것을 다시 여는 /dev/fd뿐이다. sandbox의 규칙은 {24} 같은 횟수를 못 알아듣는다 */
const profile = (box: string): string =>
  `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${box}") (literal "/dev/null") (regex #"^/dev/fd/[0-9]+$") (regex #"^/private/tmp/infradesk-[0-9a-f]+$"))`

/** bin: 상자 안의 가짜 명령을 앞에 두는 PATH. restricted: SFTP만 주는 계정처럼 */
export async function boxedSshd(t: TestContext, { bin = false, restricted = false, maxSessions }: { bin?: boolean; restricted?: boolean; maxSessions?: number } = {}) {
  const box = realpathSync(tempDir())
  const rules = realpathSync(tempDir())
  const wrap = join(rules, 'wrap.sh')
  writeFileSync(join(rules, 'box.sb'), profile(box))
  writeFileSync(wrap, `cd "$HOME" || exit 9\n[ -n "$SSH_ORIGINAL_COMMAND" ] && exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"\nexec /bin/sh\n`)
  if (restricted) writeFileSync(wrap, 'cd "$HOME" || exit 9\nexec /usr/libexec/sftp-server\n')
  const server = await practiceSshd(t, {
    home: box,
    ...(bin && { path: () => `${join(box, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin` }),
    subsystem: () => (mac ? '/usr/libexec/sftp-server' : 'internal-sftp'),
    lines: [
      ...(maxSessions === undefined ? [] : [`MaxSessions ${maxSessions}`]),
      ...(mac ? [`ForceCommand ${SANDBOX} -f ${join(rules, 'box.sb')} /bin/sh ${wrap}`, 'PermitUserRC no', 'AllowTcpForwarding no', 'PermitTunnel no'] : [])
    ]
  })
  if (mac && !restricted) await assertBoxed(server.port, readFileSync(server.key.path), box)
  return { ...server, box }
}

/** 상자 밖의 견본을 명령과 SFTP로 지우고 고쳐 본다. 하나라도 되면 시험을 시작하지 않는다 */
async function assertBoxed(port: number, privateKey: Buffer, box: string): Promise<void> {
  const outside = realpathSync(tempDir())
  const canaries = ['a', 'b'].map((name) => join(outside, name))
  for (const canary of canaries) writeFileSync(canary, 'canary\n')
  const client = new ssh2.Client()
  try {
    await new Promise<void>((resolve, reject) => client.once('ready', resolve).once('error', reject).connect({ host: '127.0.0.1', port, username: userInfo().username, privateKey }))
    const said = await new Promise<string>((resolve, reject) =>
      client.exec(`rm -f '${canaries[0]}'; echo x > '${join(outside, 'new')}'; echo ran > '${join(box, 'ran')}' && echo inside`, (error, channel) => {
        if (error) return reject(error)
        let out = ''
        channel.on('data', (data: Buffer) => (out += data)).on('close', () => resolve(out))
        channel.stderr.resume()
      })
    )
    const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, made) => (error ? reject(error) : resolve(made))))
    const refused = await new Promise<boolean>((resolve) => sftp.unlink(canaries[1]!, (error) => resolve(Boolean(error))))
    // 상자 안에는 써졌어야 명령이 돈 것이다
    assert.equal(said, 'inside\n', '상자 안의 명령이 돌지 않았어요')
    assert.ok(refused && canaries.every(existsSync) && !existsSync(join(outside, 'new')), '연습용 서버가 상자 밖을 쓸 수 있어요. 시험을 멈춰요')
  } finally {
    client.end()
  }
}
