// 지우기 전에 읽는 것, 칸 채우기와 확인, 띄우기: 연습용 sshd와 가짜 docker·sudo로. 환경변수의 값이 새는 곳이 없는지 본다
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { runTrouble } from '../../src/main/containers/troubles'
import { readRevival } from '../../src/main/containers/docker/revival'
import { createRevive } from '../../src/main/containers/revive'
import { fromImage, fromRemoved, nameFor } from '../../src/main/containers/runForm'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { runSpec } from '../../src/main/ipc/containerHandlers'
import { createRemovedContainers, type RemovedContainer } from '../../src/main/store/removedContainers'
import type { Container, RunSpec } from '../../src/shared/models/containers'
import { checkRun, runLine, splitCommand } from '../../src/shared/rules/runSpec'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { ID, answer, line } from './samples'
import { listed, setup, skip } from './setup'

const SECRET = 'S3cr3t value = # "q" \'s\' 한글'
const OLD = 'image-default-value'

const spec = (over: Partial<RunSpec> = {}): RunSpec => ({ name: 'web', ports: [], mounts: [], env: [], networks: [], restart: 'no', command: '', ...over })

test('칸 확인: 거절하는 것', () => {
  const bad = (over: Partial<RunSpec>, key: string): void => assert.ok(checkRun(spec(over))[key], `${key} ${JSON.stringify(over)}`)
  assert.deepEqual(checkRun(spec()), {})
  for (const name of ['', 'a', '-v', '_a', 'a b', 'a;b', '한글', 'a\n', 'x'.repeat(200)]) bad({ name }, 'name')
  const port = (over: object): Partial<RunSpec> => ({ ports: [{ host: '80', container: '80', proto: 'tcp', ip: '', ...over }] })
  for (const over of [{ host: '0' }, { host: '65536' }, { container: '' }, { container: 'x' }, { host: '-1' }, { ip: '-v' }, { ip: '1.2.3.4:5' }, { proto: 'sctp' }]) bad(port(over), 'port.0')
  bad({ ...port({}), networks: ['host'] }, 'port.0')
  bad({ ports: [port({}).ports![0]!, port({}).ports![0]!] }, 'port.1')
  const mount = (source: string, target: string): Partial<RunSpec> => ({ mounts: [{ source, target, readonly: false }] })
  for (const [source, target] of [['/a,volume-opt=x', '/d'], ['/a', '/d,readonly'], ['/a"', '/d'], ['/a\n', '/d'], ['rel/path', '/d'], ['-v', '/d'], ['data', 'rel'], ['data', ''], ['data', '/']]) bad(mount(source!, target!), 'mount.0')
  const env = (name: string, value: string): Partial<RunSpec> => ({ env: [{ name, value }] })
  for (const [name, value] of [['A B', 'x'], ['-e', 'x'], ['A=B', 'x'], ['', 'x'], ['A', 'x\ny'], ['A', 'x\r'], ['A', 'x\0'], ['A', 'x'.repeat(5000)]]) bad(env(name!, value!), 'env.0')
  // 값이 비어 있어도 이름 칸에 값을 넣은 것은 알린다
  bad(env('A B', ''), 'env.0')
  assert.deepEqual(checkRun(spec(env('A', ''))), {})
  for (const networks of [['-x'], ['a b'], ['a', 'a'], ['host', 'web'], ['none', 'web']]) bad({ networks }, 'network')
  bad({ restart: 'sometimes' as never }, 'restart')
  bad({ command: 'echo "a' }, 'command')
  bad({ command: 'a\nb' }, 'command')
})

test('명령 나누기와 보낼 명령 한 줄', () => {
  assert.deepEqual(splitCommand(`sh -c 'echo "a b"' --x="y z" '' a\\ b`), ['sh', '-c', 'echo "a b"', '--x=y z', '', 'a b'])
  assert.equal(
    runLine(spec({ ports: [{ host: '8080', container: '80', proto: 'tcp', ip: '127.0.0.1' }, { host: '', container: '9', proto: 'udp', ip: '' }], mounts: [{ source: 'data', target: '/var/my data', readonly: true }], env: [{ name: 'TOKEN', value: SECRET }, { name: 'EMPTY', value: '' }], restart: 'always', command: 'run --password=x' }), 'nginx:1.27'),
    "docker run -d --name web --restart always -p 127.0.0.1:8080:80 --mount 'type=volume,source=data,target=/var/my data,readonly' -e TOKEN nginx:1.27 …"
  )
})

test('화면이 보낸 것은 모양을 보고 아는 것만 옮긴다', () => {
  assert.deepEqual(runSpec({ ...spec(), image: 'evil', extra: 1 }), spec())
  for (const value of [null, 'x', { ...spec(), name: 1 }, { ...spec(), ports: [{ host: '1' }] }, { ...spec(), mounts: [null] }, { ...spec(), env: [{ name: 'A', value: 1 }] }, { ...spec(), networks: [1] }, { ...spec(), env: 'A=1' }]) assert.equal(runSpec(value), undefined, JSON.stringify(value))
})

test('지우기 전에 읽은 것의 해석: 끝까지 못 읽었으면 모르는 것', () => {
  const base = 'p {"ports":{"80/tcp":[{"HostIp":"","HostPort":"8080"}],"x":null},"network":"bridge"}'
  assert.deepEqual(readRevival(answer(base, 'f privileged memory nonsense ', 'x command', 'x user', 'e TOKEN', 'e bad name', 'ok')), {
    ports: [{ container: 80, proto: 'tcp', ip: '', host: '8080' }],
    env: ['TOKEN'],
    missing: ['privileged', 'memory', 'user'],
    command: true
  })
  assert.equal(readRevival(answer(base, 'f ', 'e TOKEN')), undefined)
  assert.equal(readRevival(answer('ok')), undefined)
})

const record = (over: Partial<RemovedContainer> = {}): RemovedContainer => ({ name: 'web', image: 'nginx:1.27', ports: [], mounts: [], networks: ['bridge'], restartPolicy: 'unless-stopped', removedAt: 1, ...over })

test('칸 채우기: 0.0.6의 기록, 새 기록, 이미지', () => {
  const old = fromRemoved(record({ ports: [{ container: 80, containerTo: 81, proto: 'tcp', host: { ip: '0.0.0.0', port: 8080 } }, { container: 80, containerTo: 81, proto: 'tcp', host: { ip: '::', port: 8080 } }], mounts: [{ type: 'volume', source: '/var/lib/docker/volumes/d/_data', target: '/data', rw: true, name: 'd' }, { type: 'bind', source: '/srv/x', target: '/x', rw: false }, { type: 'tmpfs', source: '', target: '/t', rw: true }] }))
  assert.equal(old.envUnknown, true)
  assert.deepEqual([old.env, old.networks, old.restart], [[], [], 'unless-stopped'])
  assert.deepEqual(old.ports, [{ host: '8080', container: '80', proto: 'tcp', ip: '' }, { host: '8081', container: '81', proto: 'tcp', ip: '' }])
  assert.deepEqual(old.mounts, [{ source: 'd', target: '/data', readonly: false }, { source: '/srv/x', target: '/x', readonly: true }])
  assert.deepEqual(old.missing, ['tmpfs'])
  const now = fromRemoved(record({ env: ['A'], missing: ['privileged', '<b>'], command: true, bindings: [{ container: 80, proto: 'tcp', ip: '127.0.0.1', host: '' }], networks: ['web', 'db'] }))
  assert.deepEqual([now.envUnknown, now.env, now.missing, now.hadCommand, now.networks], [undefined, ['A'], ['privileged'], true, ['web', 'db']])
  assert.deepEqual(now.ports, [{ host: '', container: '80', proto: 'tcp', ip: '127.0.0.1' }])

  const image = fromImage('louislam/uptime-kuma:1', { id: '', names: [], size: 0, ports: [{ container: 3001, proto: 'tcp' }], volumes: ['/app/data'] }, [{ name: 'uptime-kuma' } as Container])
  assert.deepEqual([image.name, image.ports, image.mounts, image.env], ['uptime-kuma-2', [{ host: '3001', container: '3001', proto: 'tcp', ip: '127.0.0.1' }], [{ source: '', target: '/app/data', readonly: false }], []])
  assert.equal(nameFor('reg:5000/x@sha256:abc', []), 'x1')
})

const MODES = [['일반 권한', false], ['sudo', true]] as const

async function ready(t: TestContext, sudo: boolean) {
  const s = await setup(t, { mode: sudo ? 'password' : 'nopasswd', recording: true })
  s.docker.install()
  s.docker.put('new-id', `${ID(9)}\n`)
  if (sudo) {
    s.docker.put('denied')
    await s.reader.list()
    const got = await s.reader.unlock(Buffer.from(s.sudo.password), () => true)
    assert.equal(got.state, 'ok', JSON.stringify(got))
  }
  const read = (name: string): string => (existsSync(join(s.docker.top, 'box', name)) ? readFileSync(join(s.docker.top, 'box', name), 'utf8') : '')
  /** 값이 있으면 안 되는 곳: docker의 인자와 환경, 명령 기록 */
  const clean = (...values: string[]): void => {
    const seen = `${s.docker.calls().join('\n')}\n${read('create-args')}\n${JSON.stringify(s.logged)}`
    for (const value of [...values, s.sudo.password]) assert.ok(!seen.includes(value), `${value}\n${seen}`)
  }
  return { ...s, read, clean }
}

const create = (s: Awaited<ReturnType<typeof ready>>, over: Partial<RunSpec>, env = '') => {
  const full = spec(over)
  return s.reader.create({ spec: full, image: 'nginx:1.27' }, Buffer.from(env), runLine(full, 'nginx:1.27'))
}

for (const [mode, sudo] of MODES) {
  test(`${mode}: 지우기 전에 읽기 — 이름만 나오고 값은 어디에도 없다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    s.docker.put('rev-base', 'p {"ports":{"80/tcp":[{"HostIp":"","HostPort":"8080"}]},"network":"bridge"}\n')
    s.docker.put('rev-flags', 'f privileged \n')
    s.docker.put('rev-hostname', `${ID(1).slice(0, 12)}\n`)
    s.docker.put('image-id', `sha256:${ID(5)}\n`)
    s.docker.put('rev-ienv', `${JSON.stringify(`PATH=${OLD}`)}\n${JSON.stringify(`SAME=${OLD}`)}\n${JSON.stringify(`CHANGED=${OLD}`)}\n`)
    s.docker.put('rev-cenv', `${JSON.stringify(`PATH=${OLD}`)}\n${JSON.stringify(`SAME=${OLD}`)}\n${JSON.stringify(`CHANGED=${SECRET}`)}\n${JSON.stringify(`DB_PASSWORD=${SECRET}`)}\n`)
    s.docker.put('rev-cmd', `["serve","--token=${OLD}x"]\n`)
    s.docker.put('rev-icmd', '["serve"]\n')
    const got = await s.reader.revival(ID(1))
    assert.deepEqual(got, { ports: [{ container: 80, proto: 'tcp', ip: '', host: '8080' }], env: ['CHANGED', 'DB_PASSWORD'], missing: ['privileged'], command: true })
    s.clean('S3cr3t', OLD)

    // 기록 파일에도 이름만
    const path = join(tempDir(), 'removed.json')
    const removed = createRemovedContainers({ path, max: 5, report: () => assert.fail() })
    await removed.add('a', { name: 'web', image: 'nginx:1.27', ports: [], mounts: [], networks: ['bridge'], restartPolicy: 'no' } as unknown as Container, { revival: got })
    assert.match(readFileSync(path, 'utf8'), /DB_PASSWORD/)
    assert.doesNotMatch(readFileSync(path, 'utf8'), /S3cr3t|image-default/)
    assert.equal(createRemovedContainers({ path, max: 5, report: () => assert.fail() }).list('a')[0]!.command, true)

    // 못 읽으면 모르는 것
    s.docker.remove('rev-cenv')
    assert.equal(await s.reader.revival(ID(1)), undefined)
  })

  test(`${mode}: 띄우기 — 값은 표준 입력으로만 가고 그대로 들어간다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    const env = `DB_PASSWORD=${SECRET}\nA=b\n`
    const got = await create(s, { ports: [{ host: '8080', container: '80', proto: 'tcp', ip: '::1' }], mounts: [{ source: '/srv/a b', target: '/x', readonly: true }], env: [{ name: 'DB_PASSWORD', value: '…' }, { name: 'A', value: '…' }], networks: ['one', 'two'], restart: 'on-failure', command: `sh -c 'echo $HOME; \`id\`'` }, env)
    assert.deepEqual(got, { state: 'done', id: ID(9), startedAt: '2027-01-01T00:00:00Z' }, JSON.stringify(s.logged))
    assert.equal(s.read('create-env'), env)
    assert.deepEqual(s.read('create-args').split('\n').slice(0, -1), ['--name', 'web', '--pull', 'never', '--restart', 'on-failure', '--network', 'one', '-p', '[::1]:8080:80', '--mount', 'type=bind,source=/srv/a b,target=/x,readonly', '--env-file', '/dev/stdin', 'nginx:1.27', 'sh', '-c', 'echo $HOME; `id`'])
    const calls = s.docker.calls().map((call) => call.split('|')[2]!.replace(/^-H \S+ /, ''))
    assert.deepEqual(calls.filter((call) => /^(network|start|rm)/.test(call)), [`network connect two ${ID(9)}`, `start ${ID(9)}`])
    s.clean('S3cr3t')
    const entry = s.logged.at(-1)!
    assert.deepEqual([entry.label, entry.risk, entry.requester, entry.result], [`${sudo ? '관리자 권한으로 ' : ''}컨테이너 띄우기: web`, 'change', 'user', 'ok'])
    assert.match(entry.command, /^docker run -d --name web .* -e DB_PASSWORD -e A nginx:1\.27 …$/)
  })

  test(`${mode}: 실패하면 우리가 만든 번호만 지우고, 오류 글의 값은 가린다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    const env = `TOKEN=${SECRET}\n`
    const removed = (): string[] => s.docker.changes().filter((call) => call.startsWith('rm'))

    // 같은 이름: 만들지 못했으니 아무것도 지우지 않는다
    s.docker.put('create-err', `Error response from daemon: Conflict. The container name "/web" is already in use. TOKEN=${SECRET}\n`)
    const taken = await create(s, {}, env)
    assert.deepEqual(taken, { state: 'failed', message: '같은 이름의 컨테이너가 있어요', errors: { name: '같은 이름의 컨테이너가 있어요' } })
    assert.ok(!JSON.stringify(taken).includes('S3cr3t'), JSON.stringify(taken))
    assert.deepEqual(removed(), [])
    s.docker.remove('create-err')

    s.docker.put('change-err', 'Error response from daemon: driver failed: Bind for 0.0.0.0:8080 failed: port is already allocated\n')
    assert.deepEqual(await create(s, {}, env), { state: 'failed', message: `서버의 8080번 포트를 이미 쓰고 있어요\n만들다 만 컨테이너 web이(가) 남았어요` })
    assert.deepEqual(removed(), [`rm -f ${ID(9)}`])
    s.docker.remove('change-err')

    s.docker.put('network-err', 'Error: network two not found\n')
    const net = await create(s, { networks: ['one', 'two'] })
    assert.deepEqual(net, { state: 'failed', message: '서버에 없는 네트워크예요', errors: { network: '서버에 없는 네트워크예요' } })
    assert.equal(removed().length, 2)
    assert.equal(s.docker.calls().filter((call) => / start /.test(call)).length, 1)
    s.clean('S3cr3t')
  })
}

test('끊기면 지우지 않고 끝났는지 모른다고 한다', { skip }, async (t) => {
  const s = await ready(t, false)
  s.docker.put('create-sleep', '2')
  const pending = create(s, {}, `TOKEN=${SECRET}\n`)
  await until(() => s.read('creates') !== '', '만드는 중', 5000)
  s.connection.close()
  assert.deepEqual(await pending, { state: 'unknown' })
  assert.deepEqual(s.docker.changes(), [])
  s.clean('S3cr3t')
})

for (const [mode, sudo] of MODES) {
  test(`${mode}: 칸 열기 — 서버에 있는 것을 확인하고, 이미지는 main이 정한다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    listed(s.docker, line(1, { name: '/other', networks: ['bridge', 'web', null] }))
    s.docker.put('volumes', 'kept\n')
    s.docker.put('named', '')
    const there = s.docker.top
    const rec = record({ image: 'nginx:1.27', env: ['TOKEN'], mounts: [{ type: 'volume', source: 'x', target: '/a', rw: true, name: 'kept' }, { type: 'volume', source: 'x', target: '/b', rw: true, name: 'lost' }, { type: 'bind', source: there, target: '/c', rw: true }, { type: 'bind', source: join(there, 'nothing/here'), target: '/d', rw: true }] })
    const list = await s.reader.list()
    assert.ok(list.state === 'ok')
    const sent: unknown[] = []
    const watch = { serverKey: () => 'one', compose: () => s.reader, view: () => ({ containers: list.containers }), run: async (...args: unknown[]) => (sent.push(args[1], String(args[2]), args[3]), { state: 'done', id: ID(9), startedAt: '2027-01-01T00:00:00Z' }) } as unknown as ContainersWatch
    const revive = createRevive({ watch: () => watch, known: { list: () => [], remove: async () => {} }, removed: { list: () => [rec, record({ name: 'other' })], remove: async () => {} }, places: () => ({ roots: [{ path: there, depth: 1 }], skipHome: [] }) })
    const rows = revive.list('a').runs!
    // 같은 이름의 컨테이너가 있는 것은 숨긴다
    assert.deepEqual(rows.map((row) => row.name), ['web'])
    const got = await revive.form('a', rows[0]!.at)
    assert.ok(got.state === 'ok', JSON.stringify(got))
    assert.deepEqual(got.draft.check, { nameTaken: false, imageMissing: false, volumes: { kept: true, lost: false }, folders: { [there]: true, [join(there, 'nothing/here')]: false } })
    assert.deepEqual(got.draft.networkOptions, ['web'])

    s.docker.put('no-image')
    s.docker.put('named', `${ID(3)}\n`)
    const again = await revive.form('a', rows[0]!.at)
    assert.ok(again.state === 'ok')
    assert.deepEqual([again.draft.check.imageMissing, again.draft.check.nameTaken], [true, true])

    assert.deepEqual(await revive.start('a', 99_999, spec()), { state: 'failed', message: '그사이 목록이 바뀌었어요. 다시 열어 주세요' })
    const invalid = await revive.start('a', rows[0]!.at, spec({ name: '-rm' }))
    assert.equal(invalid.state, 'invalid')
    assert.equal(sent.length, 0)
    await revive.start('a', rows[0]!.at, { ...spec({ env: [{ name: 'TOKEN', value: SECRET }, { name: 'E', value: '' }] }), image: 'evil' } as RunSpec)
    const [run, env, command] = sent as [{ image: string; spec: RunSpec }, string, string]
    assert.equal(run.image, 'nginx:1.27')
    assert.deepEqual(run.spec.env, [{ name: 'TOKEN', value: '…' }])
    assert.equal(env, `TOKEN=${SECRET}\n`)
    assert.doesNotMatch(command, /S3cr3t/)
  })
}

test('r44: 처음 띄우는 파일의 줄은 돌리는 스택의 이름을 갖는다', async () => {
  const watch = { serverKey: () => 'one', view: () => ({}), compose: () => ({ find: async () => '@@infradesk:begin\nr /h\n./new/compose.yml\n@@infradesk:end\n' }) } as unknown as ContainersWatch
  const revive = createRevive({ watch: () => watch, known: { list: () => [], remove: async () => {} }, removed: { list: () => [], remove: async () => {} }, places: () => ({ roots: [{ path: '/h', depth: 1 }], skipHome: [] }), ran: (_, file) => (file === '/h/new/compose.yml' ? 'given' : undefined) })
  const got = await revive.find('a')
  assert.deepEqual(got.files.map((row) => [row.name, row.project]), [['given', 'given']], JSON.stringify(got))
})

for (const [mode, sudo] of MODES) {
  test(`${mode}: 지우고 다시 띄우기 — 켜져 있으면 두고, 꺼졌으면 그 번호만 -f·-v 없이 지운 뒤 만든다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    const again = (): ReturnType<typeof create> => {
      const full = spec({})
      return s.reader.create({ spec: full, image: 'nginx:1.27', replace: { id: ID(7), startedAt: '2027-01-01T00:00:00Z' } }, Buffer.from(''), runLine(full, 'nginx:1.27'))
    }
    s.docker.put('state', 'running')
    assert.deepEqual(await again(), { state: 'failed', message: '켜져 있어서 지우지 않았어요. 컨테이너 목록에서 정지한 뒤 다시 눌러 주세요' })
    assert.deepEqual(s.docker.changes(), [])
    assert.equal(s.read('creates'), '')
    s.docker.put('state', 'exited')
    assert.deepEqual(await again(), { state: 'done', id: ID(9), startedAt: '2027-01-01T00:00:00Z' })
    assert.deepEqual(s.docker.changes().filter((call) => call.startsWith('rm') || call.startsWith('stop')), [`rm ${ID(7)}`])
    // 다시 시작하기를 되풀이하는 것은 세우고 지운다
    s.docker.put('state', 'restarting')
    assert.equal((await again()).state, 'done')
    assert.deepEqual(s.docker.changes().filter((call) => call.startsWith('rm') || call.startsWith('stop')).slice(1), [`stop ${ID(7)}`, `rm ${ID(7)}`])
  })

  test(`${mode}: 바로 꺼진 뒤에 켰던 것은(앱 밖에서도, 몇 초만이어도) 지우지 않는다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    const full = spec({})
    const again = () => s.reader.create({ spec: full, image: 'nginx:1.27', replace: { id: ID(7), startedAt: '2027-01-01T00:00:00.5Z' } }, Buffer.from(''), runLine(full, 'nginx:1.27'))
    s.docker.put('state', 'exited')
    s.docker.put('started', '2027-01-01T00:03:00.1Z')
    assert.deepEqual(await again(), { state: 'failed', message: '그사이 다시 켜졌던 컨테이너라 지우지 않았어요. 목록에서 확인해 주세요', restarted: true })
    assert.deepEqual(s.docker.changes(), [])
    assert.equal(s.read('creates'), '')
    // 다시 시작하기를 되풀이하는 것은 시작한 때를 보지 않는다
    s.docker.put('state', 'restarting')
    assert.equal((await again()).state, 'done')
    // 시작한 때가 그대로면 지우고 만든다. 만든 것의 시작한 때를 돌려준다
    s.docker.put('state', 'exited')
    s.docker.put('started', '2027-01-01T00:00:00.5Z')
    assert.deepEqual(await again(), { state: 'done', id: ID(9), startedAt: '2027-01-01T00:00:00.5Z' })
  })

  test(`${mode}: 지우기 전에 읽기는 docker를 두 번만 부른다`, { skip }, async (t) => {
    const s = await ready(t, sudo)
    s.docker.put('rev-base', 'p {"ports":{},"network":"bridge"}\n')
    s.docker.put('rev-cenv', `${JSON.stringify(`A=${SECRET}`)}\n`)
    s.docker.put('rev-ienv', '')
    s.docker.put('image-id', `sha256:${ID(5)}\n`)
    const inspects = (): string[] => s.docker.calls().filter((call) => /(?:image inspect|inspect --type)/.test(call))
    assert.deepEqual((await s.reader.revival(ID(1)))?.env, ['A'])
    assert.equal(inspects().length, 2, s.docker.calls().join('\n'))
    s.clean('S3cr3t')
  })
}

test('docker의 말에서 어느 칸인지', () => {
  const at = (said: string) => runTrouble(said, { ports: [{ host: '8080', container: '80', proto: 'tcp', ip: '' }], mounts: [{ source: 'data', target: '/d', readonly: false }, { source: '/srv/none', target: '/c', readonly: false }] })
  assert.deepEqual(at('Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /srv/none'), { field: 'mount.1', words: '서버에 없는 폴더예요' })
  assert.deepEqual(at('Error response from daemon: Conflict. The container name "/web" is already in use by container "…".'), { field: 'name', words: '같은 이름의 컨테이너가 있어요' })
  assert.equal(at('Error response from daemon: failed to set up container networking: network idr-none not found')?.field, 'network')
  assert.equal(at('Error response from daemon: No such image: a:1')?.words, '이미지가 서버에 없어요')
  for (const said of ['Bind for 0.0.0.0:8080 failed: port is already allocated', 'failed to bind host port for 0.0.0.0:8080:172.17.0.2:80/tcp: address already in use', 'failed to bind host port for [::]:8080:[fd00::2]:80/tcp: address already in use', 'listen tcp4 0.0.0.0:8080: bind: address already in use']) assert.deepEqual(at(said), { field: 'port.0', words: '서버의 8080번 포트를 이미 쓰고 있어요' }, said)
  assert.equal(at('something else'), undefined)
})
