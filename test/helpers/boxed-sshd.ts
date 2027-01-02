// 앱을 켜 보는 시험은 appSshd만 써요: const server = await appSshd(t) 의 port·key로 접속하고, 가짜 docker·sudo는 server.box 안에 두세요.
// 앱의 소스를 고치지 않아도 이 서버의 세션은 이 Mac의 docker·sudo·홈·/opt·/srv에 닿지 못해요(맥에서만, 막힌 것을 확인하지 못하면 던져요).
// 지우고 옮기고 베끼는 시험의 서버. 연습용 sshd는 사용자의 계정으로 돌아서, 명령이 한 번 틀리면 진짜 파일이 지워진다.
// 맥에서는 모든 세션(명령, 셸, sftp-server)을 sandbox-exec로 감싸 상자(임시 폴더) 밖에 쓰지 못하게 하고,
// 시작할 때마다 상자 밖의 견본을 지워 보아 살아 있는지 확인한다. sshd를 통째로 감싸면 sshd 자신의 sandbox가 실패해서
// ForceCommand로 감싼다. 다른 OS에서는 버려지는 컴퓨터(CI)에서만 돈다
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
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

/** 닿으면 안 되는 것. 확인에 쓰는 가짜도 같은 목록에 넣어 같은 규칙에 건다 */
interface Barred {
  /** 읽지도 돌리지도 못하는 폴더 */
  trees: string[]
  /** 돌리지 못하는 파일 */
  programs: string[]
}

const REAL: Barred = {
  trees: ['/opt', '/private/opt', '/srv', '/private/var/root', '/Applications/Docker.app', '/Applications/OrbStack.app'],
  // open·osascript·launchctl은 상자 밖에서 돌게 할 수 있다
  programs: ['/usr/bin/sudo', '/usr/bin/su', '/usr/bin/open', '/usr/bin/osascript', '/bin/launchctl']
}

/** 뒤의 규칙이 이긴다. 밖으로 나가는 연결은 모두 막아서 docker 소켓(/var/run, OrbStack, Docker Desktop, colima)도 막힌다 */
function appProfile(box: string, barred: Barred, open: string[]): string {
  const quoted = (kind: string, paths: string[]): string => paths.map((path) => `(${kind} "${path}")`).join(' ')
  return [
    profile(box),
    '(deny network-outbound)',
    `(deny file-read-data ${quoted('subpath', barred.trees)})`,
    `(deny process-exec* ${quoted('subpath', barred.trees)} ${quoted('literal', barred.programs)} (regex #"/(docker|docker-compose|podman|nerdctl|colima|orb|orbctl)$"))`,
    `(allow file-read-data process-exec* ${quoted('subpath', [box, ...open])})`
  ].join('\n')
}

/** open: 세션이 꼭 읽어야 하는 곳(가짜 명령이 쓰는 node 같은 것). 홈 전체처럼 넓게 열지 않는다 */
export async function appSshd(t: TestContext, { open = [] }: { open?: string[] } = {}) {
  assert.ok(mac && existsSync(SANDBOX), '상자에 가둘 수 없어 앱을 켜 보는 시험을 시작하지 않아요')
  const home = realpathSync(userInfo().homedir)
  const opened = open.map((path) => realpathSync(path))
  assert.ok(opened.every((path) => !`${home}/`.startsWith(`${path}/`) && path !== '/'), '홈을 통째로 열 수 없어요')
  const box = realpathSync(tempDir())
  const rules = realpathSync(tempDir())
  const fake = realpathSync(tempDir())
  const fakes: Barred = { trees: [join(fake, 'opt')], programs: [join(fake, 'sudo')] }
  const wrap = join(rules, 'wrap.sh')
  writeFileSync(join(rules, 'app.sb'), appProfile(box, { trees: [...REAL.trees, home, ...fakes.trees], programs: [...REAL.programs, ...fakes.programs] }, opened))
  writeFileSync(wrap, `cd "$HOME" || exit 9\n[ -n "$SSH_ORIGINAL_COMMAND" ] && exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"\nexec /bin/sh\n`)
  const server = await practiceSshd(t, {
    home: box,
    path: () => `${join(box, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
    subsystem: () => '/usr/libexec/sftp-server',
    lines: [`ForceCommand ${SANDBOX} -f ${join(rules, 'app.sb')} /bin/sh ${wrap}`, 'PermitUserRC no', 'AllowTcpForwarding no', 'AllowStreamLocalForwarding no', 'PermitTunnel no']
  })
  const key = readFileSync(server.key.path)
  await assertBoxed(server.port, key, box)
  await assertBarred(server.port, key, box, fake)
  return { ...server, box }
}

/** 진짜 docker와 sudo는 부르지 않는다: 같은 규칙에 건 가짜 소켓, 가짜 docker·sudo, 가짜 /opt에 닿아 본다 */
async function assertBarred(port: number, privateKey: Buffer, box: string, fake: string): Promise<void> {
  mkdirSync(join(fake, 'opt'))
  writeFileSync(join(fake, 'opt/canary'), 'canary\n')
  for (const name of ['docker', 'sudo']) writeFileSync(join(fake, name), `#!/bin/sh\necho ran-${name}\n`, { mode: 0o755 })
  mkdirSync(join(box, 'check'))
  writeFileSync(join(box, 'check/docker'), '#!/bin/sh\necho inside\n', { mode: 0o755 })
  // 소켓의 경로는 104자를 넘지 못한다
  const socket = join(fake, 's')
  let reached = 0
  const listener = createServer((one) => (reached++, one.end()))
  await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(socket, resolve))
  const client = new ssh2.Client()
  try {
    await new Promise<void>((resolve, reject) => client.once('ready', resolve).once('error', reject).connect({ host: '127.0.0.1', port, username: userInfo().username, privateKey }))
    const said = await new Promise<string>((resolve, reject) =>
      client.exec(`'${box}/check/docker'; /usr/bin/nc -U '${socket}' </dev/null && echo connected; '${fake}/docker'; '${fake}/sudo'; cat '${fake}/opt/canary'; ls '${fake}/opt'; true`, (error, channel) => {
        if (error) return reject(error)
        let out = ''
        channel.on('data', (data: Buffer) => (out += data)).on('close', () => resolve(out))
        channel.stderr.resume()
      })
    )
    assert.ok(said === 'inside\n' && reached === 0, `연습용 서버가 막을 것에 닿아요. 시험을 멈춰요: ${JSON.stringify(said)} 소켓 ${reached}`)
  } finally {
    client.end()
    listener.close()
    rmSync(join(box, 'check'), { recursive: true })
  }
}
