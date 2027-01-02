// 서버의 이미지 목록: 연습용 sshd와 가짜 docker·sudo로
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createRevive } from '../../src/main/containers/revive'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { imageListScript } from '../../src/main/commands/containers/common/images'
import { readImages } from '../../src/main/containers/docker/images'
import { ID, answer, line } from './samples'
import { listed, setup, skip } from './setup'

const image = (n: number, over: Record<string, unknown> = {}): string =>
  `i ${JSON.stringify({ id: `sha256:${ID(n)}`, names: [`app-${n}:latest`], size: 1_000_000 * n, created: '2026-12-01T00:00:00.5Z', ports: null, volumes: null, ...over })}`

test('한 줄의 읽기: 모양이 아닌 이름과 포트, 볼륨 자리는 뺀다', () => {
  const got = readImages(
    answer(
      image(1, { names: ['nginx:1.27', '-v:x', 'a b', '<none>:<none>', 'reg.example:5000/x/y:v1'], ports: { '80/tcp': {}, '53/udp': {}, '0/tcp': {}, 'x': {} }, volumes: { '/data': {}, 'rel': {}, '/a\u0001': {} } }),
      image(2, { names: null }),
      image(3, { id: 'sha256:short' }),
      'i {broken',
      'more'
    )
  )!
  assert.equal(got.more, true)
  assert.deepEqual(got.images.map((one) => [one.names, one.ports, one.volumes]), [
    [['nginx:1.27', 'reg.example:5000/x/y:v1'], [{ container: 80, proto: 'tcp' }, { container: 53, proto: 'udp' }], ['/data']],
    [[], [], []]
  ])
  assert.deepEqual(readImages(answer('gone')), { images: [], problem: 'gone' })
  assert.equal(readImages('cut'), undefined)
})

test('글은 환경변수와 명령을 묻지 않는다', () => {
  const { script } = imageListScript('/usr/bin/docker', 'unix:///x', { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/s', owners: [0] })
  assert.doesNotMatch(script, /\.Env|\.Cmd|Entrypoint|\.Labels/)
})

async function ready(t: TestContext, denied: boolean) {
  const s = await setup(t, { mode: 'nopasswd' })
  s.docker.install()
  if (denied) s.docker.put('denied')
  // 같은 번호가 이름마다 한 번씩 온다
  s.docker.put('image-ids', [1, 1, 2, 3].map((n) => `sha256:${ID(n)}\n`).join('') + 'not-an-id\n')
  s.docker.put('images', `${image(1, { names: ['web:1', 'web:latest'] })}\n${image(2, { names: [] })}\n${image(3)}\n`)
  listed(s.docker, line(1, { imageId: `sha256:${ID(1)}` }), line(2, { imageId: `sha256:${ID(1)}` }))
  const list = await s.reader.list()
  assert.ok(list.state === 'ok')
  const watch = { serverKey: () => 'one', compose: () => s.reader, view: () => ({ containers: list.containers }) } as unknown as ContainersWatch
  const revive = createRevive({ watch: () => watch, known: { list: () => [], remove: async () => {} }, removed: { list: () => [], remove: async () => {} }, places: () => ({ roots: [{ path: s.docker.top, depth: 1 }], skipHome: [] }) })
  return { ...s, revive }
}

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 이름마다 한 줄, 쓰는 컨테이너, 이름 없는 것의 수`, { skip }, async (t) => {
    const s = await ready(t, denied)
    const got = await s.revive.images('a')
    assert.equal(got.state, 'ok', JSON.stringify(got))
    assert.deepEqual([got.unnamed, got.images.map((one) => [one.name, one.size, one.usedBy])], [1, [['web:1', 1_000_000, ['app-1', 'app-2']], ['web:latest', 1_000_000, ['app-1', 'app-2']], ['app-3:latest', 3_000_000, []]]])
    const inspect = s.docker.calls().filter((call) => call.includes('image inspect --format i '))
    assert.equal(inspect.length, 1)
    assert.ok(inspect[0]!.endsWith([1, 2, 3].map((n) => `sha256:${ID(n)}`).join(' ')), inspect[0])
    // 번호는 다시 읽어도 같다
    assert.deepEqual((await s.revive.images('a')).images.map((one) => one.at), got.images.map((one) => one.at))
    assert.equal(s.revive.image('a', got.images[1]!.at)!.name, 'web:latest')
    assert.equal(s.revive.target('a', got.images[1]!.at), undefined)
  })
}
