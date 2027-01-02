// docker의 답을 읽는 것과 문제 판단. 서버에 붙지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { INSPECT_FORMAT } from '../../src/main/commands/containers/common/list'
import { containerPortsMax, containersMax } from '../../src/main/config/containers'
import { readList } from '../../src/main/containers/docker/list'
import { readProbe } from '../../src/main/containers/docker/probe'
import { readStats } from '../../src/main/containers/docker/stats'
import { createRest } from '../../src/main/containers/rest'
import { judgeContainer } from '../../src/shared/rules/containers'
import { answer, ID, line } from './samples'

const one = (over: Record<string, unknown>) => readList(answer('ids 1', line(1, over), 'rc 0'))!.containers[0]!

test('inspect에서 환경변수, 명령과 인자, 헬스체크 출력을 달라고 하지 않는다', () => {
  assert.doesNotMatch(INSPECT_FORMAT, /\.Env\b|\.Cmd\b|\.Args\b|\.Path\b|Entrypoint|Healthcheck|Health\.Log|json \.Config\}\}|json \.Config\.Labels|json \.State\}\}|json \.Mounts/)
  // .Id를 쓰면 docker가 map으로 다시 읽다가 헬스가 없는 컨테이너에서 실패한다
  assert.doesNotMatch(INSPECT_FORMAT, /\.Id\b/)
})

test('컨테이너 하나의 칸', () => {
  const got = one({ health: 'healthy', restarts: 3, mode: 'host', networks: ['host', null] })
  assert.deepEqual(got, {
    id: ID(1),
    name: 'app-1',
    image: 'nginx:1.27',
    state: 'running',
    health: 'healthy',
    exitCode: 0,
    oomKilled: false,
    createdAt: Date.parse('2026-12-30T01:02:03.123Z'),
    startedAt: Date.parse('2026-12-31T01:02:03.500Z'),
    restarts: 3,
    restartPolicy: 'unless-stopped',
    hostNetwork: true,
    networks: ['host'],
    ports: [],
    mounts: []
  })
})

test('포트: 안쪽만, IPv4와 IPv6, 127.0.0.1만, 이어진 범위, udp', () => {
  const range = Object.fromEntries([0, 1, 2].map((n) => [`${9000 + n}/tcp`, [{ HostIp: '0.0.0.0', HostPort: String(19000 + n) }]]))
  const got = one({
    ports: {
      '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }],
      '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '5432' }],
      '53/udp': [{ HostIp: '', HostPort: '5353' }],
      '6000/tcp': null,
      '6001/tcp': null,
      '6003/tcp': [],
      ...range,
      'x/tcp': null,
      '70000/tcp': null,
      '81/tcp': [{ HostIp: '<script>', HostPort: '1' }, { HostIp: '0.0.0.0', HostPort: 'abc' }]
    }
  })
  assert.deepEqual(got.ports, [
    { container: 53, proto: 'udp', host: { ip: '', port: 5353 } },
    { container: 80, proto: 'tcp', host: { ip: '0.0.0.0', port: 8080 } },
    { container: 80, proto: 'tcp', host: { ip: '::', port: 8080 } },
    { container: 81, proto: 'tcp' },
    { container: 5432, proto: 'tcp', host: { ip: '127.0.0.1', port: 5432 } },
    { container: 6000, containerTo: 6001, proto: 'tcp' },
    { container: 6003, proto: 'tcp' },
    { container: 9000, containerTo: 9002, proto: 'tcp', host: { ip: '0.0.0.0', port: 19000 } }
  ])
  assert.equal(got.cut, undefined)
  // 번호가 띄엄띄엄이면 줄이 늘어서 자른다
  const many = one({ ports: Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`${1000 + n * 2}/tcp`, null])) })
  assert.equal(many.ports.length, containerPortsMax)
  assert.equal(many.cut, true)
  // 아주 넓은 범위는 한 줄
  const wide = one({ ports: Object.fromEntries(Array.from({ length: 5000 }, (_, n) => [`${10000 + n}/tcp`, null])) })
  assert.deepEqual(wide.ports, [{ container: 10000, containerTo: 14999, proto: 'tcp' }])
})

test('포트가 아주 많으면 "많음"만 받는다', () => {
  assert.ok(INSPECT_FORMAT.includes('{{if gt (len .NetworkSettings.Ports) 200}}"many"{{else}}{{json .NetworkSettings.Ports}}{{end}}'))
  const got = one({ ports: 'many' })
  assert.deepEqual([got.ports, got.manyPorts], [[], true])
  assert.equal(one({}).manyPorts, undefined)
})

test('compose v2와 v1, 라벨이 없는 것', () => {
  const v2 = one({
    project: 'shop',
    service: 'bot',
    dir: '/srv/shop',
    files: '/srv/shop/compose.yml,/srv/shop/override.yml',
    depends: 'redis:service_started:false,db:service_healthy:true',
    oneoff: 'False',
    hash: 'a'.repeat(64),
    version: '2.29.1'
  })
  assert.deepEqual(v2.compose, {
    project: 'shop',
    service: 'bot',
    workingDir: '/srv/shop',
    configFiles: ['/srv/shop/compose.yml', '/srv/shop/override.yml'],
    dependsOn: [
      { service: 'redis', condition: 'service_started' },
      { service: 'db', condition: 'service_healthy' }
    ],
    oneoff: false,
    configHash: 'a'.repeat(64),
    version: '2.29.1'
  })
  const v1 = one({ project: 'old', service: 'web', oneoff: 'True', hash: 'not-a-hash', version: '1.29.2' })
  assert.deepEqual(v1.compose, { project: 'old', service: 'web', configFiles: [], dependsOn: [], oneoff: true, version: '1.29.2' })
  assert.equal(one({}).compose, undefined)
  // --env-file의 경로(내용이 아니다). 거른 것이 있으면 기억하지 않게 표시를 둔다
  assert.deepEqual(one({ project: 'p', service: 's', env: '/srv/shop/prod.env,/srv/shop/x.env' }).compose!.envFiles, ['/srv/shop/prod.env', '/srv/shop/x.env'])
  assert.equal(one({ project: 'p', service: 's', env: '/srv/a\u202Eb.env' }).compose!.envInexact, true)
  assert.match(INSPECT_FORMAT, /"env":\{\{with index \.Config\.Labels "com\.docker\.compose\.project\.environment_file"\}\}/)
})

test('이상한 글자는 거르고 긴 것은 잘렸다고 알린다', () => {
  const got = one({ name: '/a\u202Eb\u0000c', image: '\u001b[31mred', networks: ['n\u2028et', null], project: 'p'.repeat(201), service: 's', state: 'exploded', health: 'fine', policy: 'sometimes', exit: '1', restarts: -4, created: 'yesterday', started: 5 })
  assert.equal(got.name, 'abc')
  assert.equal(got.image, '[31mred')
  assert.deepEqual(got.networks, ['net'])
  assert.equal(got.compose!.project.length, 200)
  assert.equal(got.cut, true)
  assert.deepEqual([got.state, got.health, got.restartPolicy, got.exitCode, got.restarts, got.createdAt, got.startedAt], ['unknown', undefined, '', 0, 0, undefined, undefined])
})

test('깨진 줄은 그것만 빠지고, 빈 목록은 실패가 아니다', () => {
  const got = readList(answer('ids 4', line(1), 'c {"id":', line(2, { id: 'short' }), 'c null', 'noise', line(3), 'rc 1'))!
  assert.deepEqual(got.containers.map((c) => c.name), ['app-1', 'app-3'])
  assert.equal(got.count, 4)
  assert.equal(got.problem, undefined)
  assert.deepEqual(readList(answer('ids 0')), { count: 0, containers: [] })
  // 다 읽지 못했고 inspect도 실패
  assert.equal(readList(answer('ids 2', 'rc 1'))!.problem, 'failed')
  // 그사이 다 사라졌고 inspect는 0
  assert.equal(readList(answer('ids 2', 'rc 0'))!.problem, undefined)
  assert.equal(readList(answer())!.problem, 'failed')
  assert.equal(readList(answer('gone'))!.problem, 'gone')
  assert.equal(readList(answer('slow'))!.problem, 'slow')
  assert.equal(readList(answer('untrusted'))!.problem, 'untrusted')
  assert.equal(readList('@@infradesk:begin\nids 0\n'), undefined)
  const over = readList(answer(`ids ${containersMax + 1}`, ...Array.from({ length: containersMax + 5 }, (_, n) => line(n)), 'rc 0'))!
  assert.equal(over.containers.length, containersMax)
})

test('사용량: 서버의 코어 수로 나누고 단위를 읽는다', () => {
  const got = readStats(answer('cores 4', `s ${ID(1)} 150.00% 1.5MiB / 7.6GiB`, `s ${ID(2)} 900% 512kB / 2GB`, `s ${ID(3)} -- -- / --`, `s ${ID(4)} 0.00% 0B / 0B`, 's nope 1% 1B / 1B'))!
  assert.deepEqual(got.usage, [
    { id: ID(1), cpuPercent: 37.5, memoryBytes: 1572864, memoryLimitBytes: Math.round(7.6 * 1024 ** 3) },
    { id: ID(2), cpuPercent: 100, memoryBytes: 512000, memoryLimitBytes: 2e9 },
    { id: ID(3) },
    { id: ID(4), cpuPercent: 0, memoryBytes: 0 }
  ])
  // 코어 수를 모르면 CPU는 말하지 않는다
  assert.equal(readStats(answer('cores ', `s ${ID(1)} 50% 1B / 2B`))!.usage[0]!.cpuPercent, undefined)
  assert.equal(readStats(answer('gone'))!.problem, 'gone')
})

test('알아보기의 답', () => {
  assert.deepEqual(readProbe(answer('docker /usr/bin/docker', 'host unix:///var/run/docker.sock', 'version 29.1.0 27.5.1+ds1')), {
    root: false,
    podman: false,
    untrusted: false,
    path: '/usr/bin/docker',
    host: 'unix:///var/run/docker.sock',
    client: '29.1.0',
    server: '27.5.1+ds1'
  })
  const odd = readProbe(answer('root', 'docker relative', 'host unix:///a\u202Eb', 'version <b> 1', 'why something'))!
  assert.deepEqual(odd, { root: true, podman: false, untrusted: false, host: undefined, why: 'other' })
})

test('문제 판단: 사용자가 정지한 것은 멈춤이고 OOM은 문제다', () => {
  const judge = (state: string, exitCode = 0, oomKilled = false, health?: string) => {
    const got = judgeContainer({ state: state as never, exitCode, oomKilled, health: health as never })
    return got.kind === 'problem' ? got.why : got.kind
  }
  assert.deepEqual(
    [judge('running'), judge('running', 0, false, 'healthy'), judge('running', 0, false, 'starting'), judge('running', 0, false, 'unhealthy'), judge('running', 0, true)],
    ['running', 'running', 'running', 'unhealthy', 'running']
  )
  assert.deepEqual([judge('exited'), judge('exited', 137), judge('exited', 143), judge('created', 128), judge('removing')], ['stopped', 'stopped', 'stopped', 'stopped', 'stopped'])
  assert.deepEqual([judge('exited', 137, true), judge('exited', 0, true), judge('exited', 1), judge('exited', 139)], ['oom', 'oom', 'exit-code', 'exit-code'])
  assert.deepEqual([judge('exited', 0, false, 'unhealthy'), judge('paused'), judge('restarting'), judge('dead'), judge('unknown')], ['stopped', 'paused', 'restarting', 'dead', 'unknown'])
})

test('시간을 넘기면 쉬고, 또 넘기면 두 배, 되면 처음부터', () => {
  let now = 0
  const rest = createRest(() => now)
  assert.equal(rest.resting(), false)
  rest.slow()
  rest.slow()
  now = 59_999
  assert.equal(rest.resting(), true)
  now = 60_000
  assert.equal(rest.resting(), false)
  rest.slow()
  now += 119_999
  assert.equal(rest.resting(), true)
  now += 1
  rest.fine()
  rest.slow()
  now += 60_000
  assert.equal(rest.resting(), false)
  for (let i = 0; i < 20; i++) {
    rest.slow()
    now += 10 * 60_000
    assert.equal(rest.resting(), false)
  }
})

test('마운트: 컨테이너 쪽 자리의 차례로, 거른 경로는 표시, 아주 많으면 "many"', () => {
  const mount = (over: Record<string, unknown>) => ({ t: 'bind', s: '/srv/a', d: '/a', w: true, n: null, ...over })
  const got = readList(answer('ids 1', line(1, { mounts: [mount({ d: '/z' }), mount({ t: 'volume', s: '/var/lib/docker/volumes/db/_data', d: '/data', w: false, n: 'db' }), mount({ t: 'tmpfs', s: null, d: '/run' }), mount({ s: '/srv/a\u202eb', d: '/hidden' }), mount({ s: `/${'x'.repeat(401)}`, d: '/long' }), mount({ d: null }), null] }), 'rc 0'))!.containers[0]!
  assert.deepEqual(got.mounts.map((m) => [m.type, m.target, m.rw, m.inexact ?? false]), [
    ['volume', '/data', false, false],
    ['bind', '/hidden', true, true],
    ['bind', '/long', true, true],
    ['tmpfs', '/run', true, false],
    ['bind', '/z', true, false]
  ])
  assert.equal(got.mounts[0]!.name, 'db')
  assert.equal(got.mounts[3]!.source, '')
  const many = readList(answer('ids 1', line(1, { mounts: 'many' }), 'rc 0'))!.containers[0]!
  assert.deepEqual([many.mounts, many.manyMounts], [[], true])
})
