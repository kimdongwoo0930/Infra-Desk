// 환경변수: 가리는 규칙, 나온 곳, 화면으로 가는 것과 기록에 비밀값이 없는지, 목록에 없는 번호, 저장
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createEnvViews } from '../../src/main/containers/envViews'
import { saveLog } from '../../src/main/containers/saveLog'
import { createContainerViews } from '../../src/main/ipc/containerHandlers'
import { createContainersWatch } from '../../src/main/containers/watch'
import { alwaysMasked } from '../../src/shared/rules/env'
import { cleanLine } from '../../src/shared/rules/logs'
import { tempDir, unixModes } from '../helpers/temp'
import { listed, setup, skip } from './setup'
import { ID, line } from './samples'

test('늘 가리는 것: 이름의 낱말과 주소에 넣은 비밀번호', () => {
  for (const name of ['API_TOKEN', 'apikey', 'Client_Secret', 'POSTGRES_PASSWORD', 'DATABASE_URL', 'SMTP_PASS', 'DB_PWD', 'AWS_CREDENTIALS', 'SENTRY_DSN', 'BASIC_AUTH', 'PRIVATE_THING', 'MONKEY', 'PASSWORD_SALT', 'HASH_SALT', 'WALLET_SEED']) assert.ok(alwaysMasked(name, 'x'), name)
  for (const name of ['PATH', 'NODE_ENV', 'TZ', 'LANG', 'PORT']) assert.ok(!alwaysMasked(name, 'x'), name)
  assert.ok(alwaysMasked('A', 'postgres://me:pw@db:5432/app'))
  assert.ok(alwaysMasked('SPRING_APPLICATION_JSON', '{"spring.datasource.password":"x"}'))
  assert.ok(alwaysMasked('A', '{"db_password" : "x"}'))
  assert.ok(alwaysMasked('A', 'redis://:pw@cache'))
  assert.ok(alwaysMasked('A', 'amqp://u:p/w@@host'))
  assert.ok(!alwaysMasked('A', 'http://host:8080/path'))
  assert.ok(!alwaysMasked('A', 'git@github.com:a/b'))
})

const ENV = ['PATH=/usr/bin', 'NODE_ENV=production', 'API_TOKEN=tok-SECRETVALUE', 'DB=postgres://u:SECRETVALUE2@h/db', 'EMPTY=', 'BARE', 'TWICE=1', 'TWICE=2', 'LONG=' + 'a'.repeat(5000), 'MULTI=a\nb']

/** 잠긴 값을 열지 않는 시험 */
const noProof = { proof: () => ({ state: 'gone' as const }), note: () => {} }

for (const mode of ['user', 'root'] as const) {
  test(`${mode}: 가린 것의 값은 화면으로도 기록으로도 가지 않는다`, { skip }, async (t) => {
    const s = await setup(t, { mode: 'nopasswd' })
    s.docker.install()
    if (mode === 'root') s.docker.put('denied')
    s.docker.put('image-id', `sha256:${'a'.repeat(64)}\n`)
    s.docker.put('env', `e ${JSON.stringify(ENV)}\n`)
    s.docker.put('image-env', `i ${JSON.stringify(['PATH=/usr/bin', 'NODE_ENV=development'])}\n`)
    let mask = true
    const views = createEnvViews({
      read: async (_server, id) => {
        const got = await s.reader.env(id)
        return got.state === 'ok' ? { ...got, compose: true } : got
      },
      mask: () => mask,
      ...noProof
    })
    const got = await views.open(1, 'a', ID(1))
    assert.equal(got.state, 'ok')
    if (got.state !== 'ok') return
    const by = Object.fromEntries(got.rows.map((row) => [row.name, row]))
    const at = (name: string): number => by[name]!.at
    assert.deepEqual(by['PATH'], { at: at('PATH'), name: 'PATH', source: 'image', revealable: true })
    // 이름은 같고 값이 다르면 이미지의 것이 아니다
    assert.equal(by['NODE_ENV']!.source, 'compose')
    assert.deepEqual(by['API_TOKEN'], { at: at('API_TOKEN'), name: 'API_TOKEN', source: 'compose', revealable: false, locked: true })
    assert.deepEqual(by['DB'], { at: at('DB'), name: 'DB', source: 'compose', revealable: false, locked: true })
    assert.equal(got.rows.filter((row) => row.name === 'TWICE').length, 1)
    assert.ok(!JSON.stringify(got).includes('SECRETVALUE'))
    assert.ok(!JSON.stringify(got).includes('production'))
    assert.equal(views.reveal(1, 'a', ID(1), at('NODE_ENV')), 'production')
    assert.equal(views.reveal(1, 'a', ID(1), at('TWICE')), '2')
    assert.equal(views.reveal(1, 'a', ID(1), at('MULTI')), 'a\nb')
    assert.equal(views.reveal(1, 'a', ID(1), at('LONG'))!.length, 4000)
    assert.equal(views.reveal(1, 'a', ID(1), at('API_TOKEN')), undefined)
    assert.equal(views.reveal(2, 'a', ID(1), at('PATH')), undefined)
    assert.equal(views.reveal(1, 'a', ID(2), at('PATH')), undefined)
    views.clear('a')
    assert.equal(views.reveal(1, 'a', ID(1), at('PATH')), undefined)
    // 가리기를 끄면 늘 가리는 것 말고는 처음부터
    mask = false
    const open = await views.open(1, 'a', ID(1))
    assert.ok(open.state === 'ok' && open.rows.find((r) => r.name === 'NODE_ENV')!.value === 'production')
    assert.ok(!JSON.stringify(open).includes('SECRETVALUE'))
    // 기록에는 글만 있고 값이 없다. docker의 말도 없다
    const logged = JSON.stringify(s.logged)
    assert.ok(!logged.includes('SECRETVALUE') && !logged.includes('production'))
    assert.match(s.docker.calls().join('\n'), new RegExp(`^${mode === 'root' ? '1' : 'user'}\\|.*image inspect`, 'm'))
  })
}

test('없어진 컨테이너는 gone, 읽는 사이에 닫으면 버린다', { skip }, async (t) => {
  const s = await setup(t, { mode: 'nopasswd' })
  s.docker.install()
  const views = createEnvViews({ read: async (_server, id) => ((await s.reader.env(id)) as never), mask: () => true, ...noProof })
  assert.deepEqual(await views.open(1, 'a', ID(1)), { state: 'gone' })
  s.docker.put('image-id', `sha256:${'a'.repeat(64)}\n`)
  s.docker.put('env', `e ${JSON.stringify(ENV)}\n`)
  const pending = views.open(1, 'a', ID(1))
  views.close(1)
  assert.deepEqual(await pending, { state: 'failed', why: 'lost' })
  assert.equal(views.reveal(1, 'a', ID(1), 0), undefined)
})

test('목록에 없는 번호는 로그도 환경변수도 서버에 보내지 않는다', { skip }, async (t) => {
  const s = await setup(t, { mode: 'nopasswd' })
  s.docker.install()
  listed(s.docker, line(1))
  const watch = createContainersWatch({
    servers: () => ['a'],
    server: () => s.server,
    connection: () => s.connection,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    admin: s.admin,
    reader: () => s.reader,
    refreshSec: () => 3600,
    normalMin: () => 60,
    changed: () => {}
  })
  t.after(() => watch.stop())
  watch.want('a', 'tab', () => true)
  await watch.refresh('a')
  assert.equal(watch.view('a').containers?.length, 1)
  const sink = { data: () => {}, closed: () => {} }
  const before = s.docker.calls().length
  assert.deepEqual(await watch.logs('a', ID(2), { id: ID(2), tail: 10, follow: false }, sink, () => true), { state: 'gone' })
  assert.deepEqual(await watch.env('a', ID(2)), { state: 'gone' })
  assert.equal(s.docker.calls().length, before)
})

test('IPC: 모양이 아닌 번호·때·글은 아무 데도 넘기지 않는다', async () => {
  const passed: unknown[] = []
  const views = createContainerViews({
    containers: () => ({ view: () => ({ containers: [{ id: ID(1), name: 'web' }] }) }) as never,
    servers: () => ['a'],
    visible: () => true,
    send: () => {},
    logs: () => ({ open: async (...args: unknown[]) => (passed.push(args), { state: 'ok' }), ack: () => {}, stop: () => {} }) as never,
    env: () => ({ open: async () => (passed.push('env'), { state: 'ok', rows: [] }), reveal: () => 'v', close: () => {} }) as never,
    save: async (name) => (passed.push(name), `${name}.log`)
  })
  const bad = { state: 'failed', why: 'failed' }
  for (const id of ['abc', `${ID(1)} --help`, ID(1).toUpperCase().replace('0', 'G'), 5, null]) {
    assert.deepEqual(await views.openLog(1, 'a', id, { key: 1, follow: true }), bad)
    assert.deepEqual(await views.openEnv(1, 'a', id), bad)
    assert.equal(views.revealEnv(1, 'a', id, 0), undefined)
  }
  for (const request of [null, { key: 0, follow: true }, { key: 1 }, { key: 1, follow: true, since: "x'; rm -rf /" }, { key: 1, follow: true, since: 5 }]) assert.deepEqual(await views.openLog(1, 'a', ID(1), request), bad)
  assert.deepEqual(await views.openLog(1, 'z', ID(1), { key: 1, follow: true }), bad)
  assert.equal((await views.saveLog('a', ID(2), 'x')).ok, false)
  assert.equal((await views.saveLog('a', ID(1), '')).ok, false)
  assert.equal(passed.length, 0)
  assert.deepEqual(await views.saveLog('a', ID(1), 'x'), { ok: true, value: 'web.log' })
})

test('저장: <이름>-<날짜>-<시각>.log, 같은 이름이면 번호, 있는 것과 링크는 덮지 않는다', async () => {
  const top = tempDir()
  const folder = join(top, 'down')
  mkdirSync(folder)
  const now = new Date(2027, 0, 2, 3, 4, 5)
  const first = await saveLog(folder, 'web/../x', 'one\n', 'linux', now)
  // Windows의 경로는 \\라 조각으로 견준다
  assert.equal(basename(dirname(first)), 'down')
  assert.equal(basename(first), 'web_.._x-20270102-030405.log')
  // Windows는 권한이 0666으로 보인다
  if (unixModes) assert.equal(statSync(first).mode & 0o777, 0o600)
  const second = await saveLog(folder, 'web/../x', 'two\n', 'linux', now)
  assert.match(second, /030405 \(1\)\.log$/)
  assert.equal(readFileSync(first, 'utf8'), 'one\n')
  writeFileSync(join(top, 'outside'), 'keep')
  symlinkSync(join(top, 'outside'), join(folder, 'api-20270102-030405.log'))
  assert.match(await saveLog(folder, 'api', 'new', 'linux', now), /\(1\)\.log$/)
  assert.equal(readFileSync(join(top, 'outside'), 'utf8'), 'keep')
  await assert.rejects(saveLog(join(top, 'none'), 'api', 'x', 'linux', now))
})


test('안 보이는 글자로 이름을 겹쳐도 다른 값이 보이지 않고, 끼운 이름도 가린다', async () => {
  const views = createEnvViews({ read: async () => ({ state: 'ok', env: [['A\u200b', '첫째'], ['A', '둘째'], ['TO\u200bKEN', '숨김']], image: [], compose: false }), mask: () => true, ...noProof })
  const got = await views.open(1, 'a', ID(1))
  assert.ok(got.state === 'ok')
  assert.deepEqual(got.rows.map((row) => [row.name, row.revealable]), [['A', true], ['A', true], ['TOKEN', false]])
  assert.deepEqual(got.rows.map((row) => views.reveal(1, 'a', ID(1), row.at)), ['첫째', '둘째', undefined])
})

test('늘 가리는 것: 더한 낱말과 값의 모양', () => {
  for (const name of ['SLACK_WEBHOOK', 'JWT', 'SESSION_COOKIE', 'CONNECTION_STRING', 'ConnectionStrings__Default', 'DB_CONN_STR', 'GITHUB_PAT', 'PAT', 'gh.pat.ci']) assert.ok(alwaysMasked(name, 'x'), name)
  for (const name of ['PATH', 'PATTERN', 'COMPAT', 'CONNECTIONS']) assert.ok(!alwaysMasked(name, 'x'), name)
  for (const value of ['Server=db;Password=x', '-Ddb.password=x', '{"password": "x"}', '-----BEGIN RSA PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----', 'https://ghp_x@github.com/a/b', 'see http://tok@host']) assert.ok(alwaysMasked('A', value), value)
  for (const value of ['https://host/a@b', 'ssh://git@github.com/a', 'passwordless', '-----BEGIN CERTIFICATE-----']) assert.ok(!alwaysMasked('A', value), value)
})

test('서버가 준 나쁜 글 128KB도 곧 끝난다', () => {
  const size = 128 * 1024
  const fill = (unit: string): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
  const values = [fill('://:'), fill('://'), `://${fill(':')}`, `://${fill(':a')}`, fill('password'), fill('"password"'), `"password"${fill(' ')}`, fill('-----BEGIN '), fill('http://'), fill('@://:')]
  for (const value of values) {
    const began = performance.now()
    alwaysMasked('A', value)
    assert.ok(performance.now() - began < 50, value.slice(0, 20))
  }
  for (const text of [fill('\r'), `${fill('\r')}a`, fill('\x1b['), fill('\x1b]'), `\x1b[${fill('0')}`, fill('ERROR ')]) {
    const began = performance.now()
    cleanLine(`2027-01-01T00:00:00Z ${text}`, 4000)
    assert.ok(performance.now() - began < 50, JSON.stringify(text.slice(0, 12)))
  }
})
