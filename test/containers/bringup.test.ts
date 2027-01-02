// 컨테이너가 없는 compose 파일을 띄우기: 주인 확인, 이름 묻기, 같은 이름의 다른 스택, 화면이 보낸 것의 검사.
// 서버의 글은 연습용 sshd(또는 임시 폴더 안의 sh)와 가짜 docker로
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { composeFilesScript, composeNameScript, composeUpScript, type ComposeStack } from '../../src/main/commands/containers/common/compose'
import { readChecked, readNamed } from '../../src/main/containers/composePlan'
import { createRedeploys } from '../../src/main/containers/redeploys'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { createContainerViews } from '../../src/main/ipc/containerHandlers'
import type { ComposeCheck, ComposePlan, ComposeRun, ComposeStatus } from '../../src/shared/models/containers'
import { canBringUp } from '../../src/shared/rules/composeNames'
import { fakeCommand } from '../helpers/fake-command'
import { fakeDocker } from '../helpers/fake-docker'
import { ID } from './samples'
import { setup, skip } from './setup'

const HASH = (c: string): string => c.repeat(64)
// 서버의 프로세스를 이름으로 찾는 일이 있어, 나란히 도는 같은 시험과 겹치지 않는 project를 쓴다
const APP = `up${process.pid}`
const SECRET_CONFIG = `name: ${APP}\nservices:\n  web:\n    environment:\n      name: nested-secret\n      DB_PASSWORD: hunter2\n`
const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 750 && !check(); i++) await sleep(20)
  assert.ok(check(), what)
}

function project(docker: ReturnType<typeof fakeDocker>) {
  const work = docker.at('shop')
  mkdirSync(work, { mode: 0o755 })
  const file = join(work, 'compose.yml')
  writeFileSync(file, 'services:\n  web:\n    image: app-image\n', { mode: 0o644 })
  mkdirSync(docker.at('plugins'), { mode: 0o755 })
  fakeCommand(docker.at('plugins/docker-compose'), 'exit 0\n')
  return { work, file }
}

/** 임시 폴더 안에서 sh로 돌린다. me: 로그인한 계정의 uid(SUDO_UID가 그것을 정한다) */
function local(docker: ReturnType<typeof fakeDocker>, script: string, me?: number): string {
  return execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { HOME: docker.top, PATH: '/usr/bin:/bin', ...(me !== undefined && { SUDO_UID: String(me) }) } })
}

// 이 Mac에서는 root가 믿는 계정과 시험의 계정을 가를 수 없어서(가짜 docker도 내 것) root의 거절은 배포판 시험에서
test('새로 띄우는 것은 파일과 폴더가 로그인한 계정이나 root의 것이어야 한다', { skip }, () => {
  const docker = fakeDocker()
  const path = docker.install()
  const { work, file } = project(docker)
  // 시험의 계정은 믿는 uid에서 뺀다: 로그인한 계정일 때만 통과
  const places = { ...docker.places, owners: [0] }
  const host = 'unix:///var/run/docker.sock'
  const look = (stack: Partial<ComposeStack>, me: number) => readChecked(local(docker, composeFilesScript(path, host, places, { project: APP, workingDir: work, files: [file], envFiles: [], ...stack }).script, me))
  const mine = process.getuid!()
  assert.equal(look({ owned: true }, mine), 'ok')
  // 남의 것. 막힌 윗폴더의 번호는 따로 본다(sec54)
  const noDepth = (got: unknown): unknown => {
    const { depth: _, ...rest } = got as { depth?: number }
    return rest
  }
  assert.deepEqual(noDepth(look({ owned: true }, 54321)), { refused: 'owner', at: 0 })
  // 파일은 root의 것인데 작업 폴더가 남의 것
  assert.deepEqual(noDepth(look({ owned: true, files: ['/etc/hosts'] }, 54321)), { refused: 'owner', at: 1 })
  // 내 것이어도 남이 고칠 수 있으면
  chmodSync(file, 0o666)
  assert.deepEqual(look({ owned: true }, mine), { refused: 'unsafe', at: 0 })
  chmodSync(file, 0o644)
  const env = join(work, '.env')
  writeFileSync(env, 'A=1\n', { mode: 0o666 })
  chmodSync(env, 0o666)
  assert.deepEqual(look({ owned: true }, mine), { refused: 'unsafe', at: 2 })
  chmodSync(env, 0o644)
  assert.deepEqual(look({ owned: true, envFiles: [join(work, 'no.env')] }, mine), { refused: 'notfile', at: 1 })
  // 찾은 파일과 트리의 파일은 바로 가기가 아니어야 한다
  const link = join(work, 'link.yml')
  symlinkSync(file, link)
  assert.equal(look({ owned: true, files: [link] }, mine), 'ok')
  assert.deepEqual(look({ owned: true, plain: true, files: [link] }, mine), { refused: 'notfile', at: 0 })
  const theirs = readNamed(local(docker, composeNameScript(path, host, places, { workingDir: work, files: [file], envFiles: [], owned: true }).script, 54321))
  // 남의 것은 어느 자리에서 막혔는지도 알린다
  assert.ok(typeof theirs === 'object' && 'refused' in theirs && theirs.refused === 'owner' && theirs.at === 0, JSON.stringify(theirs))
  assert.ok(!docker.calls().some((call) => / config/.test(call)), '남의 파일을 compose에게 읽혔어요')
})

test('이름은 name 한 줄에서만 내보낸다. 따옴표를 벗기고, 정한 모양이 아니면 거절', { skip }, () => {
  const docker = fakeDocker()
  const path = docker.install()
  const { work, file } = project(docker)
  const ask = (config: string): string => {
    docker.put('config', config)
    return local(docker, composeNameScript(path, 'unix:///x', docker.places, { workingDir: work, files: [file], envFiles: [], owned: true }).script)
  }
  const answer = ask(SECRET_CONFIG)
  assert.deepEqual(readNamed(answer), { name: APP })
  assert.doesNotMatch(answer, /hunter2|nested-secret|services|SECRET/)
  assert.deepEqual(readNamed(ask('name: "123"\n')), { name: '123' })
  for (const bad of ['name: Bad\n', 'name: -x\n', 'name: a;b\n', 'services:\n  name: x\n', '']) assert.deepEqual(readNamed(ask(bad)), { refused: 'noname' }, bad)
  const asked = docker.calls().find((call) => call.endsWith(' config'))!
  assert.doesNotMatch(asked, / -p /)
  // config가 안 되는 것: 이름을 주면 되면 이름만 없는 것, 그래도 안 되면 compose 파일이 아니거나 틀린 것
  docker.remove('config')
  const failed = (): unknown => readNamed(local(docker, composeNameScript(path, 'unix:///x', docker.places, { workingDir: work, files: [file], envFiles: [], owned: true }).script))
  assert.deepEqual(failed(), { refused: 'badfile' })
  docker.put('config-probe')
  assert.deepEqual(failed(), { refused: 'noname' })
})

async function ready(t: TestContext, { denied = false } = {}) {
  const s = await setup(t, { mode: 'nopasswd', recording: true })
  s.docker.install()
  if (denied) s.docker.put('denied')
  const { work, file } = project(s.docker)
  s.docker.put('config', SECRET_CONFIG)
  s.docker.put('hashes', `web ${HASH('b')}\n`)
  const sent: ComposeRun[] = []
  const watch = { compose: () => s.reader, serverKey: () => 'one', busyIn: () => false, mark: (_: string, __: string, ___: ComposeStatus | undefined) => {}, view: () => ({ containers: [] }), reread: async () => true } as unknown as ContainersWatch
  const redeploys = createRedeploys({ watch: () => watch, changed: (_, run) => void sent.push(run) })
  /** 그 project의 컨테이너 하나. files가 라벨의 config_files */
  const running = (files: string): void => {
    s.docker.put('ids', `${ID(1)}\n`)
    s.docker.put(`compose-${ID(1)}`, `c ${JSON.stringify({ id: ID(1), image: 'nginx', imageId: 'sha256:old', state: 'running', project: APP, service: 'web', oneoff: 'False', version: '2.29.1', hash: HASH('a'), files, dir: work, env: '' })}\n`)
    s.docker.put(`files-${ID(1)}`, `${files}\n`)
  }
  const target = { workingDir: work, files: [file], envFiles: [] as string[] }
  const ups = (): string[] => (existsSync(join(s.docker.top, 'box/ups')) ? readFileSync(join(s.docker.top, 'box/ups'), 'utf8').split('\n').filter(Boolean) : [])
  const plan = (got: ComposeCheck): ComposePlan => {
    assert.equal(got.state, 'ok', JSON.stringify(got))
    return (got as { plan: ComposePlan }).plan
  }
  const ended = async (): Promise<ComposeRun> => {
    await until(() => redeploys.run('a', APP)?.status !== 'running', '끝나지 않았어요')
    return redeploys.run('a', APP)!
  }
  return { ...s, work, file, target, redeploys, running, sent, ups, plan, ended }
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 컨테이너가 없는 파일은 이름을 묻고 모두 새로 만드는 계획으로 띄운다`, { skip }, async (t) => {
    const s = await ready(t, { denied })
    const got = await s.redeploys.checkFile('a', s.target)
    const plan = s.plan(got)
    assert.deepEqual([plan.project, plan.fresh, plan.services], [APP, true, [{ name: 'web', action: 'create' }]])
    assert.equal(s.ups().length, 0)
    assert.deepEqual(await s.redeploys.start('a', APP, plan.ticket), { state: 'started' })
    const run = await s.ended()
    assert.deepEqual([run.status, run.fresh], ['done', true], JSON.stringify(run))
    // [다시 켜기]의 이름을 모르는 줄이 첫 파일로 상태를 찾는다. 결과를 닫으면 없다
    assert.equal(s.redeploys.projectOf('a', s.file), APP)
    assert.equal(s.redeploys.projectOf('a', `${s.file}.other`), undefined)
    assert.equal(s.redeploys.projectOf('b', s.file), undefined)
    s.redeploys.dismiss('a', APP)
    assert.equal(s.redeploys.projectOf('a', s.file), undefined)
    assert.match(s.ups()[0]!, new RegExp(`-p ${APP} --project-directory ${s.work} -f ${s.file} up -d$`))
    assert.doesNotMatch(JSON.stringify([got, run, s.sent, s.logged]), /hunter2|nested-secret/)
    assert.ok(s.logged.some((entry) => entry.label === `${denied ? '관리자 권한으로 ' : ''}compose 띄우기: ${APP}` && entry.risk === 'danger'))
  })
}

test('같은 이름의 스택: 다른 파일의 것이면 거절, 같은 파일의 것이면 재배포의 계획', { skip }, async (t) => {
  const s = await ready(t)
  s.running('/srv/other/compose.yml')
  assert.deepEqual(await s.redeploys.checkFile('a', s.target), { state: 'refused', why: 'taken' })
  assert.deepEqual(await s.redeploys.checkFile('a', { ...s.target, project: APP }), { state: 'refused', why: 'taken' })
  s.running(s.file)
  const plan = s.plan(await s.redeploys.checkFile('a', s.target))
  assert.deepEqual([plan.fresh, plan.services], [undefined, [{ name: 'web', action: 'config' }]])
})

test('확인한 뒤에 같은 이름의 다른 스택이 생기면 띄우지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  const plan = s.plan(await s.redeploys.checkFile('a', s.target))
  s.running('/srv/other/compose.yml')
  assert.deepEqual(await s.redeploys.start('a', APP, plan.ticket), { state: 'started' })
  const run = await s.ended()
  assert.equal(run.status, 'failed')
  assert.match(run.message!, /그사이 같은 이름의 스택이 생겨서/)
  assert.equal(s.ups().length, 0)
})

test('이름을 아는 파일은 묻지 않고, 파일 옆의 override는 docker처럼 같이 읽는다', { skip }, async (t) => {
  const s = await ready(t)
  const known = s.plan(await s.redeploys.checkFile('a', { ...s.target, project: APP }))
  assert.equal(known.project, APP)
  // `config`는 build: 서비스를 보려고 부른다. 이름을 묻는 것(-p 없이)은 없다
  assert.ok(!s.docker.calls().some((call) => call.endsWith(' config') && !call.includes(' -p ')))
  const override = join(s.work, 'compose.override.yml')
  writeFileSync(override, 'services: {}\n', { mode: 0o644 })
  const found = s.plan(await s.redeploys.checkFile('a', { ...s.target, plain: true }))
  assert.match(found.command, new RegExp(`-f ${s.file} -f ${override} up -d$`))
})

test('도는 중에 끊겨도 서버에서 끝까지 띄운다', { skip }, async (t) => {
  const s = await ready(t)
  s.docker.put('up-sleep', '2')
  const plan = s.plan(await s.redeploys.checkFile('a', s.target))
  assert.deepEqual(await s.redeploys.start('a', APP, plan.ticket), { state: 'started' })
  await until(() => s.ups().length === 1, '시작하지 않았어요')
  s.connection.close()
  await until(() => s.redeploys.run('a', APP)?.lost === 'waiting', '끊긴 것을 몰라요')
  assert.equal(s.redeploys.run('a', APP)?.status, 'running')
  await until(() => existsSync(join(s.docker.top, 'box/up-done')), '서버에서 끝까지 하지 않았어요')
})

test('띄우는 글: 새로 띄우는 것만 같은 이름의 스택을 up 직전에 다시 본다', () => {
  const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }
  const stack = { project: 'shop', workingDir: '/srv/shop', files: ["/srv/shop/it's.yml"], envFiles: [] }
  const script = (owned: boolean): string => composeUpScript('/usr/bin/docker', 'unix:///x', places, { stack: { ...stack, ...(owned && { owned: true as const }) }, home: '/home/u' }).script.script
  assert.match(script(true), /why=\$\(others\) \|\| \{[^\n]*\}\ns=; n=;/)
  assert.match(script(true), /case \$f in '\/srv\/shop\/it'\\''s\.yml'\|'\/srv\/shop\/it'\\''s\.yml',\*\)/)
  assert.doesNotMatch(script(false), /others|mine_any/)
})

test('화면은 번호만 보낸다. 파일 트리의 경로는 main이 다시 본다', async () => {
  const asked: unknown[] = []
  const entry = { workingDir: '/h/shop', files: ['/h/shop/compose.yml'], envFiles: [] }
  const views = createContainerViews({
    containers: () => undefined,
    servers: () => ['a'],
    visible: () => true,
    send: () => {},
    redeploys: () => ({ checkFile: async (_: string, target: unknown) => (asked.push(target), { state: 'failed' }) }) as never,
    revive: () => ({ target: (_: string, at: number) => (at === 3 ? entry : undefined), entry: () => undefined }) as never
  })
  for (const at of ['/h/shop/compose.yml', '3', 4, 0, -1, 1.5, undefined]) assert.deepEqual(await views.composeCheckFile(1, 'a', at), { state: 'failed' })
  assert.deepEqual(await views.composeCheckFile(1, 'b', 3), { state: 'failed' })
  assert.equal(asked.length, 0)
  await views.composeCheckFile(1, 'a', 3)
  assert.deepEqual(asked.pop(), { ...entry, plain: true })
  for (const path of ['compose.yml', '/a\nb/compose.yml', '/a/\u001b.yml', '/a/compose.json', '/a/compose.override.yml', `/${'a'.repeat(5000)}.yml`, 3, undefined]) {
    assert.deepEqual(await views.composeCheckPath(1, 'a', path), { state: 'failed' }, String(path))
  }
  assert.equal(asked.length, 0)
  await views.composeCheckPath(1, 'a', '/h/x y/dev.yaml')
  assert.deepEqual(asked.pop(), { workingDir: '/h/x y', files: ['/h/x y/dev.yaml'], envFiles: [], plain: true })
  assert.ok(canBringUp('docker-compose.yml') && !canBringUp('docker-compose.override.yaml') && !canBringUp('a.txt'))
})
