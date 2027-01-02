// 보안 55차: 연 뒤에 같은 이름의 기록이 바뀜, 이미지가 지워진 컨테이너를 다시 묻지 않기
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRemember } from '../../src/main/containers/remember'
import { createRevive } from '../../src/main/containers/revive'
import type { Container } from '../../src/shared/models/containers'

test('칸을 연 뒤 같은 이름의 기록이 바뀌면 다른 이미지로 띄우지 않는다', async () => {
  const record = (image: string, removedAt: number) => ({ name: 'web', image, ports: [], mounts: [], networks: ['bridge'], restartPolicy: 'no', env: [], missing: [], removedAt })
  const records = [record('good:1', 1)]
  const sent: string[] = []
  const reader = { runLook: async () => ({ volumes: new Map(), folders: new Map() }), images: async () => undefined }
  const watch = { serverKey: () => 'k', compose: () => reader, view: () => ({ containers: [] }), run: async (_: string, run: { image: string }) => (sent.push(run.image), { state: 'done', id: '9'.repeat(64) }) }
  const revive = createRevive({ watch: () => watch, known: { list: () => [], remove: async () => {} }, removed: { list: () => records, remove: async () => {} }, places: () => ({ roots: [], skipHome: [] }) } as unknown as Parameters<typeof createRevive>[0])
  const at = revive.list('a').runs![0]!.at
  const spec = { name: 'web', ports: [], mounts: [], env: [], networks: [], restart: 'no' as const, command: '' }
  assert.equal((await revive.form('a', at)).state, 'ok')
  records.push(record('other:9', 2))
  // 열린 칸의 확인을 다시 읽어도 기억한 것을 바꾸지 않는다
  assert.equal((await revive.form('a', at, true)).state, 'failed')
  assert.deepEqual(await revive.start('a', at, spec), { state: 'failed', message: '그사이 달라졌어요. 다시 열어 주세요' })
  assert.deepEqual(sent, [])
  assert.equal((await revive.form('a', at)).state, 'ok')
  assert.equal((await revive.start('a', at, spec)).state, 'done')
  assert.deepEqual(sent, ['other:9'])
})

test('이미지가 지워져 답이 없는 컨테이너는 바뀔 때만 다시 묻는다', async () => {
  let now = 0
  let asked = 0
  const remember = createRemember({ list: () => [], note: async () => {} }, () => now)
  const box = (n: string, image: string): Container => ({ id: n.repeat(64), name: n, state: 'running', imageId: `sha256:${image.repeat(64)}`, mounts: [], ports: [], networks: [], compose: { project: `p${n}`, service: 'w', configFiles: [`/s/${n}.yml`], workingDir: '/s', envFiles: [], dependsOn: [], oneoff: false } }) as unknown as Container
  const reader = { imageLabels: async (ids: readonly string[]) => (asked++, new Map(ids.filter((id) => !id.includes('bbb')).map((id) => [id, false]))) }
  for (let i = 0; i < 120; i++, now += 5000) await remember('a', [box('1', 'a'), box('2', 'b')], reader, 'k')
  assert.equal(asked, 1)
  await remember('a', [box('1', 'a'), box('3', 'b')], reader, 'k')
  assert.equal(asked, 2)
})

test('옛 기록: 포트와 환경변수를 모른다고 알린다. 만들기 전에 서버에 없는 폴더면 만들지 않는다', async () => {
  const old = { name: 'web', image: 'a:1', ports: [], mounts: [], networks: ['bridge'], restartPolicy: 'no', removedAt: 1 }
  const sent: unknown[] = []
  const reader = { runLook: async ({ folders }: { folders: string[] }) => ({ volumes: new Map(), folders: new Map(folders.map((path, i) => [i, path !== '/srv/none'])) }), images: async () => undefined }
  const watch = { serverKey: () => 'k', compose: () => reader, view: () => ({ containers: [] }), run: async (_: string, run: unknown) => (sent.push(run), { state: 'done', id: '9'.repeat(64) }) }
  const revive = createRevive({ watch: () => watch, known: { list: () => [], remove: async () => {} }, removed: { list: () => [old], remove: async () => {} }, places: () => ({ roots: [], skipHome: [] }) } as unknown as Parameters<typeof createRevive>[0])
  const at = revive.list('a').runs![0]!.at
  const opened = await revive.form('a', at)
  assert.ok(opened.state === 'ok')
  assert.deepEqual([opened.draft.portsUnknown, opened.draft.envUnknown, opened.draft.partial], [true, true, true])
  const mounts = [{ source: 'data', target: '/d', readonly: false }, { source: '/srv/none', target: '/c', readonly: false }]
  assert.deepEqual(await revive.start('a', at, { name: 'web', ports: [], mounts, env: [], networks: [], restart: 'no', command: '' }), { state: 'invalid', errors: { 'mount.1': '서버에 없는 폴더예요' } })
  assert.deepEqual(sent, [])
})
