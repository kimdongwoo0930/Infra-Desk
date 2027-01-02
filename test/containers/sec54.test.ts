// 보안 54차: 이미지 라벨이 기억이 되지 않는 것, 확인한 뒤 달라진 것, 서버가 바뀐 뒤의 기억
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { composeFilesScript } from '../../src/main/commands/containers/common/compose'
import { readChecked, readImageLabels } from '../../src/main/containers/composePlan'
import { createRedeploys } from '../../src/main/containers/redeploys'
import { createRemember } from '../../src/main/containers/remember'
import { mergeRevive } from '../../src/main/containers/reviveList'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { createKnownStacks } from '../../src/main/store/knownStacks'
import { createRemovedContainers, type RemovedContainer } from '../../src/main/store/removedContainers'
import type { ComposeCheck, ComposeRun, Container } from '../../src/shared/models/containers'
import { fakeCommand } from '../helpers/fake-command'
import { fakeDocker } from '../helpers/fake-docker'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { ID, answer } from './samples'
import { setup, skip } from './setup'

const IMAGE = (n: number): string => `sha256:${ID(100 + n)}`
const container = (n: number, files: string[], over: Partial<Container> = {}): Container =>
  ({
    id: ID(n),
    name: `app-web-${n}`,
    image: 'nginx',
    imageId: IMAGE(n),
    state: 'running',
    ports: [],
    mounts: [],
    networks: [],
    restartPolicy: 'no',
    compose: { project: 'app', service: 'web', configFiles: files, workingDir: '/srv/app', dependsOn: [], oneoff: false, version: '2.29.1' },
    ...over
  }) as unknown as Container

const store = (path = join(tempDir(), 'known.json')) => createKnownStacks({ path, max: 50, report: () => {} })

test('이미지 라벨에서 온 스택은 기억하지 않는다. 확인하지 못하면 적지 않고 나중에 다시', async () => {
  const known = store()
  const asked: string[][] = []
  let labels: Map<string, boolean> | undefined
  let time = 0
  const remember = createRemember(known, () => time)
  const reader = { imageLabels: async (images: readonly string[]) => (asked.push([...images]), labels) }
  const evil = container(2, ['/srv/app/compose.yml', '/srv/app/data/x.yml'])
  const good = container(1, ['/srv/app/compose.yml'])
  await remember('a', [evil, good], reader, 'one')
  assert.deepEqual(known.list('a'), [])
  // 못 읽었으면 곧바로 또 묻지 않는다
  await remember('a', [evil, good], reader, 'one')
  assert.equal(asked.length, 1)
  time += 10 * 60_000
  labels = new Map([[IMAGE(1), false], [IMAGE(2), true]])
  await remember('a', [evil, good], reader, 'one')
  assert.deepEqual(known.list('a').map((one) => [one.files, one.server]), [[['/srv/app/compose.yml'], 'one']])
  // 본 이미지와 기억한 스택은 다시 묻지 않는다
  await remember('a', [evil, good], reader, 'one')
  assert.equal(asked.length, 2)
  await remember('a', [evil], reader, 'one')
  assert.equal(known.list('a').length, 1)
})

test('이미지 라벨 읽기의 해석', () => {
  const got = readImageLabels(answer(`i ${IMAGE(1)}`, 'l {"files":"","dir":"","env":""}', `i ${IMAGE(2)}`, 'l {"files":"","dir":"","env":"/x"}', `i ${IMAGE(3)}`, 'l ?'))!
  assert.deepEqual([...got], [[IMAGE(1), false], [IMAGE(2), true]])
})

test('형식 1의 기억은 버리고 백업을 남긴다', () => {
  const path = join(tempDir(), 'known.json')
  writeFileSync(path, JSON.stringify({ version: 1, servers: { a: [{ project: 'app', workingDir: '/a', files: ['/a/compose.yml'], envFiles: [] }] } }))
  assert.deepEqual(store(path).list('a'), [])
  assert.ok(existsSync(`${path}.v1.backup`))
})

test('지운 기록: 라벨에서 온 것은 못 쓰고, 확인한 적 없는 것은 찾은 파일과 같을 때만', async () => {
  const removed = createRemovedContainers({ path: join(tempDir(), 'removed.json'), max: 9, report: () => assert.fail() })
  await removed.add('a', container(1, ['/srv/app/compose.yml']), { imageLabeled: true, server: 'one' })
  assert.equal(removed.list('a')[0]!.compose!.unusable, true)
  await removed.add('a', container(1, ['/srv/app/compose.yml']), { imageLabeled: false })
  assert.equal(removed.list('a')[1]!.compose!.checked, true)

  const old = (files: string[], over: Partial<RemovedContainer['compose']> = {}): RemovedContainer => ({ name: 'app-web-1', image: 'nginx', compose: { project: 'app', service: 'web', files, workingDir: '/srv/app', ...over }, ports: [], mounts: [], networks: [], restartPolicy: 'no', removedAt: 1 })
  const merge = (record: RemovedContainer, found: string[]) => {
    const got = mergeRevive({ known: [], removed: [record], containers: [], found, missing: new Set() })
    return got.removed.length
  }
  const record = old(['/srv/app/compose.yml'])
  assert.equal(merge(record, []), 0)
  assert.equal(merge(record, ['/srv/app/compose.yml']), 1)
  assert.equal(merge(record, ['/srv/app/compose.yml', '/srv/app/compose.override.yml']), 0)
  assert.equal(merge(old(['/srv/app/compose.yml', '/srv/app/data/x.yml']), ['/srv/app/compose.yml']), 0)
  assert.equal(merge(old(['/srv/app/compose.yml'], { envFiles: ['/tmp/x.env'] }), ['/srv/app/compose.yml']), 0)
  assert.equal(merge(old(['/srv/app/compose.yml'], { checked: true }), []), 1)
})

async function ready(t: TestContext) {
  const s = await setup(t, { mode: 'nopasswd', recording: true })
  s.docker.install()
  const work = s.docker.at('app')
  mkdirSync(work, { mode: 0o755 })
  const file = join(work, 'compose.yml')
  writeFileSync(file, 'services:\n', { mode: 0o644 })
  mkdirSync(s.docker.at('plugins'), { mode: 0o755 })
  fakeCommand(s.docker.at('plugins/docker-compose'), 'exit 0\n')
  s.docker.put('config', 'name: app\n')
  s.docker.put('hashes', `web ${'b'.repeat(64)}\n`)
  const there: Container[] = []
  const watch = { compose: () => s.reader, serverKey: () => 'one', busyIn: () => false, mark: () => {}, view: () => ({ containers: there }), reread: async () => true } as unknown as ContainersWatch
  const redeploys = createRedeploys({ watch: () => watch, changed: () => {} })
  const put = (files: string): void => {
    s.docker.put('ids', `${ID(1)}\n`)
    s.docker.put(`compose-${ID(1)}`, `c ${JSON.stringify({ id: ID(1), image: 'nginx', imageId: 'sha256:old', state: 'running', project: 'app', service: 'web', oneoff: 'False', version: '2.29.1', hash: 'a'.repeat(64), files, dir: work, env: '' })}\n`)
    s.docker.put(`files-${ID(1)}`, `${files}\n`)
  }
  const ups = (): string => (existsSync(join(s.docker.top, 'box/ups')) ? readFileSync(join(s.docker.top, 'box/ups'), 'utf8') : '')
  const ended = async (): Promise<ComposeRun> => {
    await until(() => redeploys.run('a', 'app')?.status !== 'running', '끝나지 않았어요')
    return redeploys.run('a', 'app')!
  }
  const ticket = (got: ComposeCheck): string => {
    assert.ok(got.state === 'ok', JSON.stringify(got))
    return got.plan.ticket
  }
  return { ...s, work, file, redeploys, there, put, ups, ended, ticket, target: { workingDir: work, files: [file], envFiles: [] as string[] } }
}

test('라벨 길로 확인한 뒤 컨테이너가 모두 없어지면 띄우지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  s.put(s.file)
  const ticket = s.ticket(await s.redeploys.checkFile('a', s.target))
  s.docker.put('ids', '')
  assert.deepEqual(await s.redeploys.start('a', 'app', ticket), { state: 'started' })
  const run = await s.ended()
  assert.deepEqual([run.status, run.message], ['failed', '그사이 컨테이너가 모두 없어졌어요. 다시 확인해 주세요'])
  assert.equal(s.ups(), '')
})

test('확인한 뒤에 생긴 컨테이너의 inspect가 실패하면 띄우지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  const ticket = s.ticket(await s.redeploys.checkFile('a', s.target))
  s.put('/srv/other/compose.yml')
  s.docker.remove(`files-${ID(1)}`)
  s.docker.put('inspect-fails')
  assert.deepEqual(await s.redeploys.start('a', 'app', ticket), { state: 'started' })
  assert.equal((await s.ended()).status, 'failed')
  assert.equal(s.ups(), '')
})

test('다른 스택의 컨테이너가 고칠 수 있는 폴더의 파일이면 알린다. 자기 스택은 말하지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  const mount = (project: string, rw: boolean): Container => container(5, ['/x'], { name: `${project}-web-1`, mounts: [{ type: 'bind', source: s.work, target: '/w', rw }], compose: { project, service: 'web', configFiles: ['/x'], dependsOn: [], oneoff: false } })
  const by = async (): Promise<string | undefined> => {
    const got = await s.redeploys.checkFile('a', s.target)
    assert.ok(got.state === 'ok', JSON.stringify(got))
    return got.plan.writableBy
  }
  s.there.push(mount('app', true), mount('ro', false))
  assert.equal(await by(), undefined)
  s.there.push(mount('blog', true))
  assert.equal(await by(), 'blog-web-1')
})

test('남의 폴더는 파일이 아니라 그 폴더의 자리를 알린다', { skip }, () => {
  const docker = fakeDocker()
  const path = docker.install()
  mkdirSync(docker.at('plugins'), { mode: 0o755 })
  fakeCommand(docker.at('plugins/docker-compose'), 'exit 0\n')
  const work = docker.at('w')
  mkdirSync(work, { mode: 0o755 })
  const file = join(work, 'compose.yml')
  writeFileSync(file, 'services:\n', { mode: 0o644 })
  chmodSync(file, 0o644)
  const { script } = composeFilesScript(path, 'unix:///x', { ...docker.places, owners: [0] }, { project: 'app', workingDir: work, files: [file], envFiles: [], owned: true, plain: true })
  const got = readChecked(execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { HOME: docker.top, PATH: '/usr/bin:/bin', SUDO_UID: '54321' } }))
  assert.ok(typeof got === 'object' && got.refused === 'owner' && got.depth !== undefined, JSON.stringify(got))
})
