// 새 이미지로 띄우기의 체크 둘과 이미지 받기. 서버의 글은 연습용 sshd와 가짜 docker로
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pullScript } from '../../src/main/commands/containers/common/pull'
import { commandOf } from '../../src/main/containers/composePlan'
import { createPulls } from '../../src/main/containers/pulls'
import { createRedeploys } from '../../src/main/containers/redeploys'
import { troubleOf } from '../../src/main/containers/troubles'
import type { ContainersWatch } from '../../src/main/containers/watch'
import type { ComposeRun, PullRun } from '../../src/shared/models/containers'
import { withOptions } from '../../src/shared/rules/upOptions'
import { fakeCommand } from '../helpers/fake-command'
import { setup, skip } from './setup'

const IMAGE = 'nginx:1.27-alpine'
const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 750 && !check(); i++) await sleep(20)
  assert.ok(check(), what)
}

test('체크하면 그대로인 서비스가 "새 이미지가 있으면"이 되고 명령 줄이 따라 바뀐다', () => {
  const services = [{ name: 'web', action: 'same' as const }, { name: 'worker', action: 'same' as const }, { name: 'db', action: 'config' as const }]
  const actions = (pull: boolean, build: boolean): string[] => withOptions(services, ['worker'], { pull, build }).map((one) => one.action)
  assert.deepEqual(actions(false, false), ['same', 'same', 'config'])
  assert.deepEqual(actions(true, false), ['newer', 'newer', 'config'])
  assert.deepEqual(actions(false, true), ['same', 'newer', 'config'])
  const stack = { project: 'app', workingDir: '/srv/app', files: ['/srv/app/compose.yml'], envFiles: [] }
  assert.equal(commandOf(stack), 'docker compose -p app -f /srv/app/compose.yml up -d')
  assert.equal(commandOf(stack, { pull: true, build: true }), 'docker compose -p app -f /srv/app/compose.yml up -d --pull always --build')
})

test('아는 까닭만 우리 말로. 관리자 권한이면 내 로그인을 못 쓴다고 덧붙인다', () => {
  assert.match(troubleOf(['error getting credentials - err: exit status 1, out: `keychain cannot be accessed. User interaction is not allowed. (-25308)`'], false)!, /키체인/)
  assert.match(troubleOf(['write /var/lib/docker/tmp/x: no space left on device'], false)!, /저장 공간/)
  const denied = 'Error response from daemon: pull access denied for a/b, repository does not exist or may require authorization'
  assert.match(troubleOf([denied], false)!, /^받을 수 없는 이미지예요/)
  assert.doesNotMatch(troubleOf([denied], false)!, /관리자/)
  assert.match(troubleOf([denied], true)!, /관리자 권한으로 돌 때는/)
  assert.match(troubleOf(['Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host'], false)!, /네트워크/)
  assert.equal(troubleOf(['permission denied while trying to connect to the Docker daemon socket'], false), undefined)
  assert.equal(troubleOf(['something else'], false), undefined)
})

test('받는 글: 이름 모양이 아니거나 번호뿐인 것은 만들지 않는다', () => {
  const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }
  for (const bad of ['sha256:' + 'a'.repeat(64), "a'; id", '-x', '']) assert.throws(() => pullScript('/usr/bin/docker', 'unix:///x', places, bad, false), TypeError, bad)
  assert.match(pullScript('/usr/bin/docker', 'unix:///x', places, IMAGE, false).script.script, / pull 'nginx:1\.27-alpine'/)
})

async function ready(t: TestContext, { denied = false, mode = 'nopasswd' as 'nopasswd' | 'password' } = {}) {
  const s = await setup(t, { mode, recording: true })
  s.docker.install()
  if (denied) s.docker.put('denied')
  const live: { reader: typeof s.reader | undefined; key: string } = { reader: s.reader, key: 'one' }
  const watch = { compose: () => live.reader, serverKey: () => live.key } as unknown as ContainersWatch
  const sent: PullRun[] = []
  const pulls = createPulls({ watch: () => watch, changed: (_, run) => void sent.push(run) })
  const now = (): PullRun => pulls.list('a')[0]!
  const ended = async (): Promise<PullRun> => {
    await until(() => now().status !== 'running', '끝나지 않았어요')
    return now()
  }
  const box = (name: string): string => join(s.docker.top, 'box', name)
  const pulled = (): string[] => (existsSync(box('pulls')) ? readFileSync(box('pulls'), 'utf8').split('\n').filter(Boolean) : [])
  return { ...s, live, sent, pulls, now, ended, box, pulled }
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 이미지를 받는다. 두 번 눌러도 한 번이고 출력은 기록에 남지 않는다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    s.docker.put('pull-sleep', '1')
    const both = await Promise.all([s.pulls.start('a', IMAGE), s.pulls.start('a', IMAGE)])
    assert.deepEqual(both.map((one) => one.state).sort(), ['busy', 'started'])
    const run = await s.ended()
    assert.equal(run.status, 'done', JSON.stringify(run))
    assert.equal(run.line, `Status: Downloaded newer image for ${IMAGE}`)
    assert.deepEqual(s.pulled(), [IMAGE])
    const recorded = s.logged.filter((e) => e.command === `docker pull ${IMAGE}`)
    assert.deepEqual(recorded.map((e) => [e.risk, e.result, e.exit]), [['change', 'ok', 0]])
    assert.doesNotMatch(JSON.stringify(s.logged), /Pulling fs layer|sudo-pass/)
    const env = readFileSync(s.box('pull-env'), 'utf8')
    // 일반 권한이면 docker를 찾는 자리가 PATH에 붙는다(docker-credential-…). root면 믿는 자리만
    assert.equal(new RegExp(`^PATH=.*${s.docker.places.dirs[0]}`, 'm').test(env), !denied, env)
    assert.equal(/^DOCKER_CONFIG=\/var\/empty\/infradesk-none$/m.test(env), denied)
  })

  test(`${name}: 받는 중에 끊겨도 서버에서 끝까지 받고, 다시 붙으면 결과를 본다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    s.docker.put('pull-sleep', '2')
    assert.deepEqual(await s.pulls.start('a', IMAGE), { state: 'started' })
    await until(() => s.pulled().length === 1, '시작하지 않았어요')
    s.connection.close()
    s.live.reader = undefined
    await until(() => s.now().lost === 'waiting', '끊긴 것을 몰라요')
    assert.equal(s.now().status, 'running')
    s.live.reader = await s.reconnect()
    s.pulls.sync()
    const run = await s.ended()
    assert.deepEqual([run.status, run.lost], ['done', undefined], JSON.stringify(run))
    assert.equal(s.pulled().length, 1)
  })
}

test('받지 못하면 아는 까닭은 우리 말로, 모르는 것은 마지막 줄 그대로', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('pull-err', 'Error response from daemon: unauthorized: authentication required\n')
  await s.pulls.start('a', IMAGE)
  const run = await s.ended()
  assert.equal(run.status, 'failed')
  assert.match(run.message!, /^받을 수 없는 이미지예요/)
  s.docker.put('pull-err', 'Error response from daemon: strange thing\n')
  assert.deepEqual(await s.pulls.start('a', IMAGE), { state: 'started' })
  assert.equal((await s.ended()).message, 'Error response from daemon: strange thing')
  assert.deepEqual(await s.pulls.start('a', 'sha256:' + 'a'.repeat(64)), { state: 'failed' })
  // 서버가 달라지면 앞의 것은 보이지 않는다
  s.live.key = 'two'
  assert.deepEqual(s.pulls.list('a'), [])
})

const HASH = 'a'.repeat(64)
// 나란히 도는 같은 시험의 프로세스와 겹치지 않는 project
const APP = `pl${process.pid}`

async function stack(t: TestContext) {
  const s = await setup(t, { mode: 'nopasswd', recording: true })
  s.docker.install()
  const work = s.docker.at('app')
  mkdirSync(work, { mode: 0o755 })
  const file = join(work, 'compose.yml')
  writeFileSync(file, 'services:\n  web:\n    image: app-image\n', { mode: 0o644 })
  mkdirSync(s.docker.at('plugins'), { mode: 0o755 })
  fakeCommand(s.docker.at('plugins/docker-compose'), 'exit 0\n')
  s.docker.put('config', `name: ${APP}\nservices:\n  web:\n    image: app-image\n    environment:\n      DB_PASSWORD: hunter2\n  worker:\n    build:\n      context: /srv/app\n      args:\n        TOKEN: hunter2\n    image: w\nvolumes:\n  build:\n`)
  s.docker.put('hashes', `web ${HASH}\nworker ${HASH}\n`)
  const watch = { compose: () => s.reader, serverKey: () => 'one', busyIn: () => false, mark: () => {}, view: () => ({ containers: [] }), reread: async () => true } as unknown as ContainersWatch
  const redeploys = createRedeploys({ watch: () => watch, changed: (_: string, __: ComposeRun) => {} })
  const plan = async () => {
    const got = await redeploys.checkFile('a', { workingDir: work, files: [file], envFiles: [] })
    assert.equal(got.state, 'ok', JSON.stringify(got))
    return (got as Extract<typeof got, { state: 'ok' }>).plan
  }
  const ups = (): string => (existsSync(join(s.docker.top, 'box/ups')) ? readFileSync(join(s.docker.top, 'box/ups'), 'utf8') : '')
  const run = async (ticket: string, options: { pull: boolean; build: boolean }): Promise<string> => {
    assert.deepEqual(await redeploys.start('a', APP, ticket, options), { state: 'started' })
    await until(() => redeploys.run('a', APP)?.status !== 'running', '끝나지 않았어요')
    assert.equal(redeploys.run('a', APP)?.status, 'done', JSON.stringify(redeploys.run('a', APP)))
    return ups().trim().split('\n').at(-1)!
  }
  return { ...s, plan, run }
}

test('build:가 있는 서비스의 이름만 알리고, 고른 것만 up에 붙는다', { skip }, async (t) => {
  const s = await stack(t)
  const plan = await s.plan()
  assert.deepEqual([plan.builds, plan.canPull], [['worker'], true])
  assert.doesNotMatch(JSON.stringify(plan), /hunter2|TOKEN|context/)
  assert.match(await s.run(plan.ticket, { pull: false, build: false }), / up -d$/)
  assert.match(await s.run((await s.plan()).ticket, { pull: true, build: true }), / up -d --pull always --build$/)
})

test('--pull을 모르는 compose와 build:가 없는 스택에는 골라도 붙지 않는다', { skip }, async (t) => {
  const s = await stack(t)
  s.docker.put('no-pull')
  s.docker.put('config', `name: ${APP}\nservices:\n  web:\n    image: app-image\n`)
  const plan = await s.plan()
  assert.deepEqual([plan.builds, plan.canPull], [undefined, undefined])
  assert.match(await s.run(plan.ticket, { pull: true, build: true }), / up -d$/)
})
