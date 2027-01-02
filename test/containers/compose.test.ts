// compose 재배포. 판단은 순수한 함수로, 서버에서 도는 글은 연습용 sshd와 가짜 docker·sudo로 본다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { composeHashScript, composeInspectScript, composeUpScript, type ComposeStack } from '../../src/main/commands/containers/common/compose'
import { BEGIN, END } from '../../src/main/commands/containers/common/frame'
import { commandOf, readHashes, readInspect, servicesOf, type ComposeContainer } from '../../src/main/containers/composePlan'
import { realClock } from '../../src/main/containers/detached'
import { createRedeploys } from '../../src/main/containers/redeploys'
import type { ContainersWatch } from '../../src/main/containers/watch'
import type { ComposeRun, ComposeStatus } from '../../src/shared/models/containers'
import { fakeCommand } from '../helpers/fake-command'
import { remembering } from '../helpers/redeploys'
import { ID } from './samples'
import { setup, skip } from './setup'

const HASH = (c: string): string => c.repeat(64)
const answer = (...lines: string[]): string => `\n${BEGIN}\n${lines.join('\n')}\n${END}\n`
const label = (over: Record<string, string> = {}): string =>
  `c ${JSON.stringify({ id: ID(1), image: 'nginx', imageId: 'sha256:old', state: 'running', project: 'app', service: 'web', oneoff: 'False', version: '2.29.1', hash: HASH('a'), files: '/srv/app/compose.yml', dir: '/srv/app', env: '', ...over })}`

test('파일이 아닌 경로, 다른 라벨, 이미지에서 온 라벨은 받지 않는다', () => {
  const why = (...lines: string[]): string | undefined => {
    const got = readInspect(answer(...lines), 'app')
    return 'refused' in got ? got.refused : undefined
  }
  assert.equal(why(label()), undefined)
  for (const path of ['compose.yml', '-', '--project-directory=/x', 'oci://a/b', 'https://example.com/c.yml', 'git@host:repo.git', '/srv/a\nb', '/srv/a\u001bb']) {
    assert.equal(why(label({ files: path })), 'path', JSON.stringify(path))
    assert.equal(why(label({ dir: path })), 'path', JSON.stringify(path))
    assert.equal(why(label({ env: path })), 'path', JSON.stringify(path))
  }
  assert.equal(why(label({ files: '/srv/app/compose.yml,relative.yml' })), 'path')
  assert.equal(why(label({ files: '' })), 'path')
  assert.equal(why(label({ files: 'docker-compose.yml', version: '1.29.2' })), 'v1')
  const others: Record<string, string>[] = [{ files: '/tmp/evil.yml' }, { dir: '/tmp' }, { env: '/tmp/.env' }, { project: 'other' }]
  for (const other of others) assert.equal(why(label(), label({ id: ID(2), ...other })), 'differs')
  assert.equal(why(label(), 'l {"files":"/tmp/evil.yml","dir":""}'), 'image-labels')
  // compose run으로 띄운 것은 서비스가 아니다
  assert.equal(why(label(), label({ id: ID(2), oneoff: 'True', files: '/x' })), undefined)
  assert.equal(why(label({ oneoff: 'True' })), 'gone')
})

test('해시와 이미지로 서비스마다 어떻게 되는지 정한다', () => {
  const one = (service: string, over: Partial<ComposeContainer> = {}): ComposeContainer => ({ id: ID(1), image: 'i', imageId: 'x', current: 'x', state: 'running', service, hash: HASH('a'), ...over })
  const line = (name: string, c = 'a'): string => `${name} ${HASH(c)}`
  const got = servicesOf([one('same'), one('config'), one('image', { current: 'y' }), one('stopped', { state: 'exited' }), one('gone')], [line('same'), line('config', 'b'), line('image'), line('stopped'), line('new')])
  assert.deepEqual(Object.fromEntries(got.map((s) => [s.name, s.action])), { config: 'config', image: 'image', new: 'create', stopped: 'start', gone: 'orphan', same: 'same' })
  assert.deepEqual(servicesOf([one('web')], undefined), [{ name: 'web', action: 'unknown' }])
  // 해시의 줄이 아닌 것은 버린다
  assert.deepEqual(readHashes(answer('home /home/u', 'hashes', line('web'), 'DB_PASSWORD=hunter2')), { home: '/home/u', lines: [line('web')] })
})

const stack = (over: Partial<ComposeStack> = {}): ComposeStack => ({ project: 'app', workingDir: '/srv/app', files: ['/srv/app/compose.yml'], envFiles: [], ...over })

test('라벨에서 온 값은 따옴표로 감싸 넣고, 이상한 것은 글을 만들지 않는다', () => {
  const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }
  const host = 'unix:///var/run/docker.sock'
  const nasty = "/srv/a'; touch /tmp/x #/$(id)"
  const { script } = composeUpScript('/usr/bin/docker', host, places, { stack: stack({ workingDir: nasty, files: [`${nasty}/c.yml`] }), home: '/home/u' }).script
  assert.match(script, /'\/srv\/a'\\''; touch \/tmp\/x #\/\$\(id\)\/c\.yml'/)
  assert.doesNotMatch(script.replaceAll("'\\''", ''), /^[^']*(?:'[^']*'[^']*)*touch \/tmp\/x/)
  for (const bad of [stack({ project: 'App' }), stack({ project: '-x' }), stack({ project: 'a;b' }), stack({ files: ['c.yml'] }), stack({ envFiles: ['-e'] }), stack({ workingDir: '/a\nb' }), stack({ files: [] })]) {
    assert.throws(() => composeHashScript('/usr/bin/docker', host, places, bad), TypeError)
  }
  assert.throws(() => composeInspectScript('/usr/bin/docker', host, places, "a'b"), TypeError)
  // up에 덧붙이는 옵션이 없다
  assert.doesNotMatch(script, /--remove-orphans|--build|--force-recreate|(?:^| )-y(?: |$)| -V /m)
  assert.equal(commandOf(stack({ workingDir: '/other dir', envFiles: ['/srv/app/prod.env'] })), "docker compose -p app --project-directory '/other dir' -f /srv/app/compose.yml --env-file /srv/app/prod.env up -d")
})

// 서버의 프로세스를 이름으로 찾는 일이 있어, 이 Mac에서 나란히 도는 같은 시험과 겹치지 않는 project를 쓴다
const APP = `app${process.pid}`
const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  for (let i = 0; i < ms / 20 && !check(); i++) await sleep(20)
  assert.ok(check(), what)
}

async function ready(t: TestContext, { denied = false, mode = 'nopasswd' as 'nopasswd' | 'password', timeoutMs = 0 } = {}) {
  const s = await setup(t, { mode, recording: true })
  s.docker.install()
  if (denied) s.docker.put('denied')
  const work = s.docker.at('app')
  mkdirSync(work, { mode: 0o755 })
  const file = join(work, 'compose.yml')
  writeFileSync(file, 'services:\n  web:\n    image: app-image\n', { mode: 0o644 })
  mkdirSync(s.docker.at('plugins'), { mode: 0o755 })
  fakeCommand(s.docker.at('plugins/docker-compose'), 'exit 0\n')
  const inspected = (over: Record<string, string> = {}): string => `${label({ project: APP, files: file, dir: work, ...over })}\n`
  s.docker.put('ids', `${ID(1)}\n`)
  s.docker.put(`compose-${ID(1)}`, inspected())
  s.docker.put('hashes', `web ${HASH('b')}\n`)
  const marks: (ComposeStatus | undefined)[] = []
  const sent: ComposeRun[] = []
  const reader = timeoutMs ? { ...s.reader, composeUp: (request: Parameters<typeof s.reader.composeUp>[0], output: (chunk: Buffer) => void) => s.reader.composeUp(request, output, timeoutMs) } : s.reader
  /** 끊긴 뒤에 바꿔 끼운다. 없으면 아직 붙지 않은 것 */
  const live: { reader: typeof reader | undefined } = { reader }
  const watch = { compose: () => live.reader, busyIn: () => false, mark: (_: string, __: string, status: ComposeStatus | undefined) => void marks.push(status), view: () => ({ containers: [] }), reread: async () => true } as unknown as ContainersWatch
  const server = { key: 'one' }
  const time = { ahead: 0 }
  const clock = { ...realClock, mono: () => performance.now() + time.ahead }
  Object.assign(watch, { serverKey: () => server.key })
  const made = createRedeploys({ watch: () => watch, changed: (_, run) => void sent.push(run), clock })
  const redeploys = remembering(made)
  const ups = (): string[] => (existsSync(join(s.docker.top, 'box/ups')) ? readFileSync(join(s.docker.top, 'box/ups'), 'utf8').split('\n').filter(Boolean) : [])
  const upDone = (): boolean => existsSync(join(s.docker.top, 'box/up-done'))
  const ended = async (): Promise<ComposeRun> => {
    await until(() => redeploys.run('a', APP)?.status !== 'running', '끝나지 않았어요')
    return redeploys.run('a', APP)!
  }
  // 이 시험의 up이 쓴 폴더 중 남은 것. /tmp를 통째로 세면 나란히 도는 시험의 것이 섞인다
  const parents = join(s.docker.top, 'box/up-parent')
  const left = (): string[] => [...new Set((existsSync(parents) ? readFileSync(parents, 'utf8') : '').match(/infradesk-compose\.[A-Za-z0-9]+/g))].filter((name) => existsSync(join('/tmp', name)))
  return { ...s, live, work, file, inspected, redeploys, made, server, time, marks, sent, ups, upDone, ended, left }
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 미리 보고 재배포한다. 오류 글과 출력은 기록에 남지 않고 임시 파일은 지운다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    const checked = await s.redeploys.check('a', APP)
    assert.equal(checked.state, 'ok', JSON.stringify(checked))
    assert.deepEqual(checked.state === 'ok' && checked.plan.services, [{ name: 'web', action: 'config' }])
    assert.equal(s.ups().length, 0)
    assert.deepEqual(await s.redeploys.start('a', APP), { state: 'started' })
    const run = await s.ended()
    assert.equal(run.status, 'done', JSON.stringify(run))
    assert.deepEqual(run.lines, ['Container app-web-1  Recreate', 'Container app-web-1  Started'])
    assert.equal(s.ups().length, 1)
    assert.match(s.ups()[0]!, /compose --ansi never --progress plain -p app\d+ --project-directory \S+ -f \S+ up -d$/)
    assert.deepEqual(s.left(), [])
    const recorded = s.logged.filter((e) => e.risk === 'danger')
    assert.equal(recorded.length, 1)
    assert.deepEqual([recorded[0]!.requester, recorded[0]!.result, recorded[0]!.exit], ['user', 'ok', 0])
    // 서버의 오류 글(비밀값이 섞일 수 있다)은 화면으로도 기록으로도 가지 않고, 출력은 기록에 남지 않는다
    assert.doesNotMatch(JSON.stringify([run, s.sent, checked]), /hunter2|SECRET|sudo-pass/)
    assert.doesNotMatch(JSON.stringify(s.logged), /hunter2|Container app-web-1|sudo-pass/)
    // 실행하는 환경은 비운 것
    const env = readFileSync(join(s.docker.top, 'box/compose-env'), 'utf8')
    assert.match(env, /^LC_ALL=C$/m)
    assert.doesNotMatch(env, /^(?:SSH_|COMPOSE_|DOCKER_HOST)/m)
    assert.equal(/^DOCKER_CONFIG=\/var\/empty\/infradesk-none$/m.test(env), denied)
    // root의 빌드가 부르는 git은 내 계정의 설정을 읽지 않는다
    for (const word of [/^GIT_CONFIG_GLOBAL=\/dev\/null$/m, /^GIT_CONFIG_NOSYSTEM=1$/m, /^BUILDX_GIT_INFO=0$/m]) assert.equal(word.test(env), denied)
  })
}

test('확인한 뒤에 파일이 바뀌면 아무것도 하지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  s.docker.put('hashes', `web ${HASH('c')}\n`)
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'started' })
  const run = await s.ended()
  assert.equal(run.status, 'failed')
  assert.match(run.message!, /그사이 파일이 바뀌었어요/)
  assert.equal(s.ups().length, 0)
  assert.deepEqual(s.left(), [])
  // 한 번 확인한 것은 다시 쓰지 않는다
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'failed' })
})

test('sudo: root가 읽을 때만 다르면 그렇게 말한다', { skip }, async (t) => {
  const s = await ready(t, { denied: true })
  // root로 읽으면 다른 해시
  const path = s.docker.at('system/docker')
  const body = readFileSync(path, 'utf8').replace('if has hashes; then', `if [ -n "\${IDR_FAKE_ROOT:-}" ] && has root-hashes; then cat "$box/root-hashes"; elif has hashes; then`)
  writeFileSync(path, body)
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  s.docker.put('root-hashes', `web ${HASH('d')}\n`)
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'started' })
  const run = await s.ended()
  assert.match(run.message!, /관리자 권한으로 읽으면 내용이 달라/)
  assert.equal(s.ups().length, 0)
})

test('두 번 눌러도 한 번만 돌고, 도는 동안은 다시 확인하지 않는다. 닫아도 지우지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-sleep', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  const both = await Promise.all([s.redeploys.start('a', APP), s.redeploys.start('a', APP)])
  assert.deepEqual(both.map((one) => one.state).sort(), ['busy', 'started'])
  assert.deepEqual(await s.redeploys.check('a', APP), { state: 'busy' })
  s.redeploys.dismiss('a', APP)
  assert.equal(s.redeploys.run('a', APP)?.status, 'running')
  assert.equal((await s.ended()).status, 'done')
  assert.equal(s.ups().length, 1)
  s.redeploys.dismiss('a', APP)
  assert.equal(s.redeploys.run('a', APP), undefined)
  assert.equal(s.marks.at(-1), undefined)
})

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 도는 중에 연결이 끊겨도 서버에서 끝까지 하고 임시 파일을 지운다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    s.docker.put('up-sleep', '2')
    assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
    assert.deepEqual(await s.redeploys.start('a', APP), { state: 'started' })
    await until(() => s.ups().length === 1, '시작하지 않았어요')
    assert.equal(s.upDone(), false)
    s.connection.close()
    await until(() => s.redeploys.run('a', APP)?.lost === 'waiting', '끊긴 것을 몰라요')
    assert.equal(s.redeploys.run('a', APP)?.status, 'running')
    await until(s.upDone, '서버의 일이 멈췄어요')
    assert.equal(s.ups().length, 1)
    await until(() => s.left().length === 0, `남았어요: ${s.left().join()}`)
  })
}

// 이미지를 받는 compose처럼 줄을 이어 찍는다. 따라 읽던 쪽이 끊긴 뒤에도 보낼 것이 생긴다
function chatty(path: string): void {
  const before = readFileSync(path, 'utf8')
  const after = before.replace("echo ' Container app-web-1  Recreate'", 'for i in 1 2 3 4 5 6 7 8 9 10; do echo " web Pulling $i"; sleep 0.3; done')
  assert.notEqual(after, before)
  writeFileSync(path, after)
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 따라 읽다 끊겨도 compose가 도는 동안은 임시 폴더를 지우지 않는다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    chatty(s.docker.at('system/docker'))
    assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
    await s.redeploys.start('a', APP)
    await until(() => s.ups().length === 1, '시작하지 않았어요')
    await sleep(500)
    const dir = join('/tmp', s.left()[0]!)
    s.connection.close()
    while (!s.upDone()) {
      assert.ok(existsSync(dir), '도는 중에 지웠어요')
      await sleep(50)
    }
    await until(() => s.left().length === 0, `남았어요: ${s.left().join()}`)
  })

  test(`${name}: 도는 중에 그 이름이 링크를 넣은 다른 폴더로 바뀌어도 따라가지 않는다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    s.docker.put('up-sleep', '2')
    assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
    await s.redeploys.start('a', APP)
    await until(() => s.ups().length === 1, '시작하지 않았어요')
    await sleep(300)
    const dir = join('/tmp', s.left()[0]!)
    // 끊어서 따라 읽는 쪽을 멈추고, 누가 폴더를 지우고 같은 이름을 다시 만든 것처럼 한다
    s.connection.close()
    const victim = s.docker.at('victim')
    const victimDir = s.docker.at('victim-dir')
    writeFileSync(victim, '중요한 파일\n')
    mkdirSync(victimDir)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir)
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    symlinkSync(victim, join(dir, 'rc.tmp'))
    symlinkSync(victimDir, join(dir, 'rc'))
    symlinkSync(victim, join(dir, 'out'))
    await until(s.upDone, '서버의 일이 멈췄어요')
    await sleep(1500)
    assert.equal(readFileSync(victim, 'utf8'), '중요한 파일\n')
    assert.deepEqual(readdirSync(victimDir), [])
    assert.deepEqual(readdirSync(dir).sort(), ['out', 'rc', 'rc.tmp'])
  })
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 끊긴 뒤 다시 붙으면 남은 출력과 결과를 이어 본다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    s.docker.put('up-sleep', '2')
    assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
    await s.redeploys.start('a', APP)
    await until(() => s.ups().length === 1, '시작하지 않았어요')
    s.connection.close()
    s.live.reader = undefined
    await until(() => s.redeploys.run('a', APP)?.lost === 'waiting', '끊긴 것을 몰라요')
    // 아직 붙지 않았으면 그대로
    s.redeploys.sync()
    assert.equal(s.redeploys.run('a', APP)?.lost, 'waiting')
    s.live.reader = await s.reconnect()
    s.redeploys.sync()
    const run = await s.ended()
    assert.deepEqual([run.status, run.lost], ['done', undefined], JSON.stringify(run))
    // 처음부터 다시 읽어도 겹치지 않는다
    assert.deepEqual(run.lines, ['Container app-web-1  Recreate', 'Container app-web-1  Started'])
    assert.equal(s.ups().length, 1)
    await until(() => s.left().length === 0, `남았어요: ${s.left().join()}`)
    assert.doesNotMatch(JSON.stringify([s.logged, run, s.sent]), /hunter2|sudo-pass/)
  })
}

test('서버의 주소·계정·호스트 키가 달라졌으면 이어 붙지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-sleep', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  await until(() => s.ups().length === 1, '시작하지 않았어요')
  s.connection.close()
  await until(() => s.redeploys.run('a', APP)?.lost === 'waiting', '끊긴 것을 몰라요')
  s.live.reader = await s.reconnect()
  s.server.key = 'two'
  const before = s.docker.calls().length
  s.redeploys.sync()
  assert.equal((await s.ended()).status, 'unknown')
  assert.equal(s.docker.calls().length, before)
})

test('서버의 결과가 지워진 뒤에 붙으면 끝을 모른다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-sleep', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  await until(() => s.ups().length === 1, '시작하지 않았어요')
  s.connection.close()
  await until(() => s.left().length === 0, '결과를 지우지 않았어요')
  s.live.reader = await s.reconnect()
  s.redeploys.sync()
  const run = await s.ended()
  assert.deepEqual([run.status, run.lost], ['unknown', undefined], JSON.stringify(run))
})

test('sudo: 비밀번호를 잊었으면 저절로 묻지 않고, 다시 넣은 뒤 [결과 보기]로 이어 본다', { skip }, async (t) => {
  const s = await ready(t, { denied: true, mode: 'password' })
  assert.equal((await s.reader.unlock(Buffer.from(s.sudo.password), () => true)).state, 'ok')
  s.docker.put('up-sleep', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  await until(() => s.ups().length === 1, '시작하지 않았어요')
  s.connection.close()
  s.admin.forgetAll()
  await until(() => s.redeploys.run('a', APP)?.lost === 'waiting', '끊긴 것을 몰라요')
  const again = await s.reconnect()
  s.live.reader = again
  s.redeploys.sync()
  await until(() => s.redeploys.run('a', APP)?.lost === 'password', '비밀번호가 필요한 것을 몰라요')
  assert.deepEqual(await s.redeploys.resume('a', APP), { state: 'password' })
  assert.equal((await again.unlock(Buffer.from(s.sudo.password), () => true)).state, 'ok')
  assert.deepEqual(await s.redeploys.resume('a', APP), { state: 'started' })
  const run = await s.ended()
  assert.equal(run.status, 'done', JSON.stringify(run))
  assert.doesNotMatch(JSON.stringify([s.logged, run, s.sent]), /sudo-pass/)
})

test('오래 걸리면 끝을 모른다고 하고 서버의 일은 간다', { skip }, async (t) => {
  const s = await ready(t, { timeoutMs: 700 })
  s.docker.put('up-sleep', '2')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  const late = await s.ended()
  assert.deepEqual([late.status, late.unseen], ['unknown', 'late'])
  await until(s.upDone, '서버의 일이 멈췄어요')
  await until(() => s.left().length === 0, '임시 파일이 남았어요')
})

test('출력이 많으면 뒤의 것만 남기고, 실패한 종료 코드는 실패다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-many')
  s.docker.put('up-rc', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  const run = await s.ended()
  assert.equal(run.status, 'failed')
  assert.equal(run.lines.length, 500)
  assert.equal(run.dropped, 3002 - 500)
  assert.equal(run.lines.at(-2), 'line 3000')
  assert.ok(s.sent.length < 50, `${s.sent.length}번 보냈어요`)
})

test('compose v2가 없거나, root가 읽을 파일을 남이 바꿀 수 있으면 확인에서 멈춘다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('compose-version', '1.29.2')
  assert.deepEqual(await s.redeploys.check('a', APP), { state: 'refused', why: 'nocompose' })
  // 파일이 없어도 compose v2가 없다는 것이 먼저다
  s.docker.put(`compose-${ID(1)}`, s.inspected({ files: `${s.work}/none.yml` }))
  assert.deepEqual(await s.redeploys.check('a', APP), { state: 'refused', why: 'nocompose' })
  s.docker.remove('compose-version')
  s.docker.put(`compose-${ID(1)}`, s.inspected({ files: `${s.work}/none.yml` }))
  assert.deepEqual(await s.redeploys.check('a', APP), { state: 'refused', why: 'notfile', file: `${s.work}/none.yml` })
  assert.equal(s.ups().length, 0)
})

test('sudo: 남이 쓸 수 있는 compose 파일은 root로 돌리지 않는다', { skip }, async (t) => {
  const s = await ready(t, { denied: true })
  chmodSync(s.file, 0o666)
  assert.deepEqual(await s.redeploys.check('a', APP), { state: 'refused', why: 'unsafe', file: s.file })
  chmodSync(s.file, 0o644)
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
})

test('sudo: 도는 중에 화면을 잠가도 끝까지 따라 읽는다', { skip }, async (t) => {
  const s = await ready(t, { denied: true, mode: 'password' })
  assert.equal((await s.reader.unlock(Buffer.from(s.sudo.password), () => true)).state, 'ok')
  s.docker.put('up-sleep', '1')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'started' })
  s.reader.close('화면 잠금')
  s.admin.forgetAll()
  const run = await s.ended()
  assert.equal(run.status, 'done', JSON.stringify(run))
  assert.deepEqual(s.left(), [])
  assert.doesNotMatch(JSON.stringify([s.logged, run, s.sent]), /sudo-pass/)
})

test('값이 없는 변수는 이름만 알리고, 다시 만드는 것이 없으면 말하지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  // 파이프로 받으면 따옴표 앞에 \\가 붙고, 터미널이면 없다
  s.docker.put(
    'warn',
    'time="2027-01-01T00:00:00Z" level=warning msg="The \\"TAG\\" variable is not set. Defaulting to a blank string."\nWARN[0000] The "DB_PASSWORD" variable is not set. Defaulting to a blank string.\nWARN[0000] The "a;b" variable is not set.\nerror: PASSWORD=hunter2\n'
  )
  const got = await s.redeploys.check('a', APP)
  assert.ok(got.state === 'ok', JSON.stringify(got))
  assert.deepEqual(got.plan.unset, ['DB_PASSWORD', 'TAG'])
  assert.doesNotMatch(JSON.stringify([got, s.logged]), /hunter2|SECRET|Defaulting/)
  // 열한 개부터는 더 있다는 것만
  s.docker.put('warn', [...'ABCDEFGHIJKL'].map((name) => `WARN[0000] The "V_${name}" variable is not set.\n`).join(''))
  const many = await s.redeploys.check('a', APP)
  assert.ok(many.state === 'ok' && many.plan.unset?.length === 10 && many.plan.unsetMore, JSON.stringify(many))
  s.docker.put('hashes', `web ${HASH('a')}\n`)
  const same = await s.redeploys.check('a', APP)
  assert.ok(same.state === 'ok' && same.plan.unset === undefined, JSON.stringify(same))
})

test('끊긴 뒤 서버에서 아직 도는 중이면 겹쳐 돌리지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-sleep', '3')
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  await s.redeploys.start('a', APP)
  await until(() => s.ups().length === 1, '시작하지 않았어요')
  // 앱을 다시 켠 것처럼 아무것도 모르는 새 것으로 묻는다
  const watch = { compose: () => s.reader, serverKey: () => 'one', busyIn: () => false, mark: () => {} } as unknown as ContainersWatch
  const again = createRedeploys({ watch: () => watch, changed: () => {} })
  assert.deepEqual(await again.check('a', APP), { state: 'refused', why: 'busy' })
  await s.ended()
  // 끝난 뒤 지우기를 기다리는 셸은 도는 것이 아니다
  assert.equal((await again.check('a', APP)).state, 'ok')
})

test('확인한 번호가 아니거나, 서버가 바뀌었거나, 본 지 오래면 시작하지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  const got = await s.redeploys.check('a', APP)
  assert.ok(got.state === 'ok')
  assert.deepEqual(await s.made.start('a', APP, 'other'), { state: 'failed' })
  s.server.key = 'two'
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'failed' })
  s.server.key = 'one'
  assert.equal((await s.redeploys.check('a', APP)).state, 'ok')
  s.time.ahead = 11 * 60_000
  assert.deepEqual(await s.redeploys.start('a', APP), { state: 'failed' })
  assert.equal(s.ups().length, 0)
})

test('이미지가 environment_file 라벨을 달고 있으면 받지 않는다', () => {
  const got = readInspect(answer(label(), 'l {"files":"","dir":"","env":"/data/evil.env"}'), 'app')
  assert.deepEqual(got, { refused: 'image-labels' })
})

/** 이 계정의 기본 그룹이 계정과 같은 이름이고 다른 구성원이 없는지(Ubuntu의 일반 계정). 앱의 글과 따로 본다 */
function soleGroup(): boolean {
  const read = (what: 'passwd' | 'group'): string[][] => {
    let text: string
    try {
      text = execFileSync('getent', [what], { encoding: 'utf8' })
    } catch {
      text = readFileSync(`/etc/${what}`, 'utf8')
    }
    return text.split('\n').map((row) => row.split(':'))
  }
  const name = userInfo().username
  const gid = String(process.getgid!())
  const group = read('group').find((row) => row[2] === gid)
  return group?.[0] === name && (group[3] ?? '').split(',').every((member) => !member || member === name) && read('passwd').every((row) => row[3] !== gid || row[0] === name)
}

test('남이 쓸 수 있는 파일은 docker 그룹의 계정으로도 받지 않고, 나만 있는 그룹의 쓰기는 받는다', { skip }, async (t) => {
  for (const denied of [false, true]) {
    const s = await ready(t, { denied })
    const state = async (): Promise<string> => {
      const got = await s.redeploys.check('a', APP)
      return got.state === 'refused' ? got.why : got.state
    }
    chmodSync(s.file, 0o666)
    assert.equal(await state(), 'unsafe', `denied ${denied}`)
    chmodSync(s.file, 0o644)
    chmodSync(s.work, 0o777)
    assert.equal(await state(), 'unsafe', `denied ${denied} 폴더`)
    // 막힌 것이 폴더면 폴더라고 하고 그 경로를 준다
    assert.deepEqual(await s.redeploys.check('a', APP), { state: 'refused', why: 'unsafe', file: s.work, folder: true })
    chmodSync(s.work, 0o755)
    assert.equal(await state(), 'ok')
    // 이 Mac의 계정은 이름과 같은 그룹이 없다: root는 그룹 쓰기를 받지 않고, 일반 권한은 그룹을 보지 않는다
    chmodSync(s.file, 0o664)
    assert.equal(await state(), denied && !(statSync(s.file).gid === process.getgid!() && soleGroup()) ? 'unsafe' : 'ok')
  }
})
