// [다시 켜기]: compose 파일 찾기, 목록 합치기, 본 적 있는 스택. 찾는 글은 늘 임시 폴더의 HOME과 임시 폴더의
// 찾는 곳으로만 돌린다: 이 컴퓨터의 홈, /opt, /srv를 훑지 않는다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { composeFindScript, readFound } from '../../src/main/commands/containers/common/composeFind'
import { findPlaces, type FindPlaces } from '../../src/main/commands/containers/places'
import { createRevive } from '../../src/main/containers/revive'
import { filesOfFound, mergeRevive, stacksSeen } from '../../src/main/containers/reviveList'
import { reviveRow, retryFind } from '../../src/renderer/src/features/containers/rules'
import { createKnownStacks, type KnownStack } from '../../src/main/store/knownStacks'
import { createRemovedContainers, type RemovedContainer } from '../../src/main/store/removedContainers'
import type { Container, ContainersView } from '../../src/shared/models/containers'
import { tempDir } from '../helpers/temp'
import { setup, skip } from './setup'

const COMPOSE = 'services:\n  web:\n    image: app-image\n'

/** 임시 폴더 하나와 그 안에 파일을 만드는 것 */
function box() {
  const top = realpathSync(tempDir())
  const put = (path: string, content = COMPOSE): string => {
    mkdirSync(dirname(join(top, path)), { recursive: true })
    writeFileSync(join(top, path), content)
    return join(top, path)
  }
  return { top, put }
}

/** 진짜 홈이나 /opt를 훑는 글은 시험에서 돌지 않는다 */
function temporary(path: string): void {
  assert.ok(path.startsWith(`${realpathSync(tmpdir())}/`), `임시 폴더가 아니에요: ${path}`)
}

function find(home: string, places: FindPlaces, known: string[] = [], path = process.env['PATH']!) {
  temporary(home)
  for (const root of places.roots) if (root.path !== '~') temporary(root.path)
  const { script } = composeFindScript(places, known)
  const stdout = execFileSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { HOME: home, PATH: path } })
  return readFound(stdout)!
}

const at = (roots: FindPlaces['roots'], skipHome: string[] = []): FindPlaces => ({ roots, skipHome })
const HOME = (depth = 5): FindPlaces['roots'] => [{ path: '~', depth }]
const unix = process.platform === 'win32'

test('찾는 이름, 깊이, 빼는 폴더, 바로 가기, 제어 글자가 든 경로', { skip: unix }, () => {
  const { top, put } = box()
  const wanted = ['compose.yml', 'compose.yaml', 'docker-compose.yml', 'docker-compose.dev.yaml', 'compose-prod.yml'].map((name) => put(`home/a/${name}`))
  wanted.push(put("home/b c/it's [x] *?/compose.yml"), put('home/1/2/3/4/compose.yml'))
  put('home/1/2/3/4/5/compose.yml')
  for (const dir of ['.cache', 'node_modules', 'vendor', 'venv', 'x/site-packages', 'a/.git']) put(`home/${dir}/compose.yml`)
  for (const name of ['compose.json', 'mycompose.yml', 'docker.yml', 'a/compose.yml.bak']) put(`home/${name}`)
  mkdirSync(join(top, 'home/d/compose.yml'), { recursive: true })
  const outside = put('outside/compose.yml')
  symlinkSync(outside, join(top, 'home/link-compose.yml'))
  symlinkSync(outside, join(top, 'home/d/docker-compose.yml'))
  symlinkSync(dirname(outside), join(top, 'home/linked'))
  put('home/new\nline/compose.yml')
  put('home/esc\u001b/compose.yml')
  put('home/tab\tdir/compose.yml')

  const got = find(join(top, 'home'), at(HOME()))
  assert.deepEqual([...got.files].sort(), wanted.sort())
  assert.equal(got.more, false)
})

test('찾는 곳마다의 깊이, 홈 아래가 아닌 곳, 없는 곳, 홈이 바로 가기', { skip: unix }, () => {
  const { top, put } = box()
  const files = [put('home/app/compose.yml'), put('shared/x/y/compose.yml')]
  put('shared/x/y/z/compose.yml')
  symlinkSync(join(top, 'home'), join(top, 'home-link'))
  const got = find(join(top, 'home-link'), at([...HOME(), { path: join(top, 'shared'), depth: 3 }, { path: join(top, 'nowhere'), depth: 3 }]))
  assert.deepEqual(got.files, [join(top, 'home-link/app/compose.yml'), files[1]])
})

test('맥은 홈 바로 아래의 권한 창이 뜨는 폴더에 들어가지 않는다. 그 안의 것은 있는지도 묻지 않는다', { skip: unix }, () => {
  assert.deepEqual(findPlaces(true).skipHome, ['Library', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music', 'Public', 'Applications'])
  assert.deepEqual(findPlaces(false).skipHome, [])
  assert.deepEqual(findPlaces(false).roots, [{ path: '~', depth: 5 }, { path: '/opt', depth: 3 }, { path: '/srv', depth: 3 }])
  const { top, put } = box()
  const deeper = put('home/work/Documents/compose.yml')
  for (const name of findPlaces(true).skipHome) put(`home/${name}/compose.yml`)
  // 홈이 아닌 곳의 같은 이름은 들어간다
  const shared = put('shared/Library/compose.yml')
  const places = at([...HOME(), { path: join(top, 'shared'), depth: 3 }], [...findPlaces(true).skipHome])
  const got = find(join(top, 'home'), places, [join(top, 'home/Documents/gone.yml'), join(top, 'home/gone.yml')])
  assert.deepEqual(got.files, [deeper, shared])
  assert.deepEqual(got.missing, [1])
})

test('기억한 파일이 없는지. 읽을 수 없는 폴더 안의 것은 없다고 하지 않는다', { skip: unix || process.getuid?.() === 0 }, () => {
  const { top, put } = box()
  const here = put('home/app/compose.yml')
  const hidden = put('closed/app/compose.yml')
  chmodSync(join(top, 'closed'), 0)
  try {
    const got = find(join(top, 'home'), at(HOME()), [here, join(top, 'home/app/gone.yml'), hidden, join(top, 'home/gone/dir/compose.yml')])
    assert.deepEqual(got.missing, [1, 3])
  } finally {
    // 임시 폴더를 지울 수 있게
    chmodSync(join(top, 'closed'), 0o755)
  }
})

test('수와 시간에 걸리면 찾은 것까지와 더 있다는 표시', { skip: unix }, () => {
  const { top, put } = box()
  for (let i = 0; i < 105; i++) put(`home/s${i}/compose.yml`)
  const many = find(join(top, 'home'), at(HOME()))
  assert.equal(many.files.length, 100)
  assert.equal(many.more, true)
  // 시간: timeout이 끝낸 것(124)
  const slow = box()
  slow.put('bin/timeout', '#!/bin/sh\necho ./slow/compose.yml\nexit 124\n')
  chmodSync(join(slow.top, 'bin/timeout'), 0o755)
  slow.put('home/a/compose.yml')
  const got = find(join(slow.top, 'home'), at(HOME()), [], `${join(slow.top, 'bin')}:/usr/bin:/bin`)
  assert.deepEqual(got.files, [join(slow.top, 'home/slow/compose.yml')])
  assert.equal(got.more, true)
  assert.throws(() => composeFindScript(at([]), []), TypeError)
  assert.equal(readFound('no end'), undefined)
})

test('override는 docker가 고르는 기본 파일에 붙고 혼자서는 줄이 아니다', () => {
  const found = ['/a/compose.override.yml', '/a/docker-compose.yml', '/a/compose.yaml', '/a/docker-compose.override.yml', '/a/docker-compose.dev.yml', '/b/compose.override.yaml', '/c/docker-compose.yml', '/c/docker-compose.override.yaml']
  assert.deepEqual(filesOfFound(found), [['/a/docker-compose.yml'], ['/a/compose.yaml', '/a/compose.override.yml'], ['/a/docker-compose.dev.yml'], ['/c/docker-compose.yml', '/c/docker-compose.override.yaml']])
})

const box1 = (over: Partial<Container['compose'] & object> = {}, more: Partial<Container> = {}): Container => ({
  id: '1', name: 'shop-web-1', image: 'i', state: 'running', exitCode: 0, oomKilled: false, restarts: 0, restartPolicy: '', hostNetwork: false, networks: [], ports: [], mounts: [],
  compose: { project: 'shop', service: 'web', configFiles: ['/h/shop/compose.yml'], workingDir: '/h/shop', dependsOn: [], oneoff: false, ...over },
  ...more
})
const known = (project: string, file = `/h/${project}/compose.yml`): KnownStack => ({ project, workingDir: dirname(file), files: [file], envFiles: [] })
const record = (project: string, service: string, removedAt: number, over: Partial<NonNullable<RemovedContainer['compose']>> = {}): RemovedContainer => ({
  name: `${project}-${service}-1`, image: 'i', ports: [], mounts: [], networks: [], restartPolicy: '', removedAt,
  compose: { project, service, files: [`/h/${project}/compose.yml`], workingDir: `/h/${project}`, checked: true, ...over }
})

test('기억할 스택: 한 번짜리, v1, 거르거나 자른 경로, 상대 경로는 빼고 env 파일의 경로를 담는다', () => {
  assert.deepEqual(stacksSeen([box1({ envFiles: ['/h/shop/prod.env'] }), box1({ service: 'db' })]), [{ project: 'shop', workingDir: '/h/shop', files: ['/h/shop/compose.yml'], envFiles: ['/h/shop/prod.env'] }])
  for (const over of [{ oneoff: true }, { version: '1.29.2' }, { inexact: true as const }, { envInexact: true as const }, { configFiles: ['compose.yml'] }, { configFiles: [] }, { workingDir: 'rel' }, { envFiles: ['rel.env'] }, { project: 'Bad Name' }]) {
    assert.deepEqual(stacksSeen([box1(over)]), [], JSON.stringify(over))
  }
})

test('합치기: 컨테이너 없음, 일부, 모두, 파일 없음, 같은 이름의 다른 파일, 이름은 기억한 것이나 폴더', () => {
  const got = mergeRevive({
    known: [known('down'), known('part'), known('all'), known('lost'), known('shop', '/h/other/compose.yml')],
    removed: [],
    containers: [box1({ project: 'part', configFiles: ['/h/part/compose.yml'], workingDir: '/h/part' }), box1({ project: 'part', configFiles: ['/h/part/compose.yml'], workingDir: '/h/part', service: 'db' }, { state: 'exited' }), box1({ project: 'all', configFiles: ['/h/all/compose.yml'], workingDir: '/h/all' }), box1()],
    found: ['/h/down/compose.yml', '/h/new folder/compose.yml', '/h/new folder/compose.override.yml', '/h/shop/compose.yml'],
    missing: new Set(['/h/lost/compose.yml', '/h/part/compose.yml'])
  })
  const look = got.files.map((row) => [row.name, row.files[0], `${row.running}/${row.total}`, Boolean(row.missing), Boolean(row.known)])
  assert.deepEqual(look, [
    // 컨테이너가 있거나 찾은 파일은 기억을 지워도 줄이 남아 [목록에서 삭제]가 없다
    ['all', '/h/all/compose.yml', '1/1', false, false],
    ['down', '/h/down/compose.yml', '0/0', false, false],
    ['lost', '/h/lost/compose.yml', '0/0', true, true],
    ['new folder', '/h/new folder/compose.yml', '0/0', false, false],
    // 컨테이너가 있으면 파일이 없다고 하지 않는다
    ['part', '/h/part/compose.yml', '1/2', false, false],
    ['shop', '/h/other/compose.yml', '0/0', false, true],
    ['shop', '/h/shop/compose.yml', '1/1', false, false]
  ])
  assert.deepEqual(got.files.find((row) => row.name === 'new folder')!.files, ['/h/new folder/compose.yml', '/h/new folder/compose.override.yml'])
})

test('지운 컨테이너: 같은 서비스가 있으면 숨기고, 여러 번이면 새것 하나, 다시 켤 수 없는 것은 뺀다', () => {
  const got = mergeRevive({
    known: [],
    removed: [record('shop', 'web', 1), record('shop', 'db', 2), record('shop', 'db', 5), record('old', 'run', 3, { unusable: true }), { ...record('x', 'y', 4), compose: undefined }, record('gone', 'api', 4, { workingDir: undefined })],
    containers: [box1()],
    found: [],
    missing: new Set()
  })
  assert.deepEqual(got.removed.map((one) => [one.name, one.file, one.removedAt]), [['shop-db-1', '/h/shop/compose.yml', 5], ['gone-api-1', '/h/gone/compose.yml', 4]])
  assert.deepEqual(got.files.map((row) => row.name), ['gone', 'shop'])
})

test('본 적 있는 스택: 바뀐 것이 있을 때만 적고, 상한을 넘으면 지금 없는 오래된 것부터, 서버를 지우면 같이', async () => {
  const path = join(box().top, 'known-stacks.json')
  const store = createKnownStacks({ path, max: 3, report: () => assert.fail() })
  const saved = (): string => readFileSync(path, 'utf8')
  await store.note('a', [known('one'), known('two')])
  const first = saved()
  await new Promise((done) => setTimeout(done, 20))
  writeFileSync(path, `${first} `)
  await store.note('a', [known('two'), known('one')])
  assert.equal(saved(), `${first} `, '바뀐 것이 없는데 적었어요')
  await store.note('a', [known('three')])
  await store.note('a', [known('four')])
  assert.deepEqual(store.list('a').map((s) => s.project), ['two', 'three', 'four'])
  // 지금 있는 것이 상한보다 많으면 읽을 때마다 바꾸지 않는다
  const many = ['two', 'three', 'four', 'five', 'six'].map((name) => known(name))
  await store.note('a', many)
  const full = saved()
  writeFileSync(path, `${full} `)
  await store.note('a', many)
  assert.equal(saved(), `${full} `)
  // 파일이 같고 내용이 바뀌면 새것으로
  await store.note('a', [{ ...known('four'), envFiles: ['/h/four/x.env'] }])
  assert.deepEqual(createKnownStacks({ path, max: 3, report: () => assert.fail() }).list('a').at(-1)!.envFiles, ['/h/four/x.env'])
  await store.note('b', [known('one')])
  await store.remove('a', '/h/four/compose.yml')
  assert.ok(!store.list('a').some((s) => s.project === 'four'))
  await store.forget('a')
  assert.deepEqual([store.list('a').length, store.list('b').length], [0, 1])
})

test('목록의 번호: 서버가 바뀌면 앞의 번호는 쓰지 못하고, 지우면 기록만 없어진다. 찾기는 한 번에 하나', async () => {
  const dir = box().top
  const store = createKnownStacks({ path: join(dir, 'known.json'), max: 50, report: () => assert.fail() })
  const removed = createRemovedContainers({ path: join(dir, 'removed.json'), max: 50, report: () => assert.fail() })
  await store.note('a', [known('shop'), known('blog')])
  await removed.add('a', box1({ service: 'gone' }, { name: 'shop-gone-1' }), { imageLabeled: false })
  let server = 'one'
  let sent = 0
  let answer: (text: string | undefined) => void = () => {}
  const view: ContainersView = { containers: [] }
  const revive = createRevive({
    watch: () => ({ serverKey: () => server, view: () => view, run: async () => ({ state: 'failed' as const }), compose: () => ({ find: () => (sent++, new Promise<string | undefined>((resolve) => (answer = resolve))) }) as never }),
    known: store,
    removed,
    places: () => at([{ path: dir, depth: 2 }])
  })
  const before = revive.list('a')
  assert.equal(before.searched, undefined)
  assert.deepEqual(before.files.map((row) => row.name), ['blog', 'shop'])
  const shop = before.files[1]!.at
  assert.deepEqual(revive.target('a', shop)?.files, ['/h/shop/compose.yml'])
  assert.equal(before.removed[0]!.at, shop)
  const [one, two] = [revive.find('a'), revive.find('a')]
  answer(`@@infradesk:begin\nr /h\n./new/compose.yml\nn 1\n@@infradesk:end\n`)
  assert.deepEqual(await one, await two)
  assert.equal(sent, 1)
  assert.equal((await one).searched, 'done')
  assert.deepEqual((await one).files.map((row) => [row.name, Boolean(row.missing)]), [['blog', true], ['new', false], ['shop', false]])
  assert.equal(revive.list('a').files.find((row) => row.name === 'shop')!.at, shop)
  // 지운 컨테이너의 줄만, 그다음 파일의 줄
  await revive.forget('a', shop, 'gone')
  assert.equal(revive.list('a').removed.length, 0)
  assert.equal(store.list('a').length, 2)
  await revive.forget('a', shop)
  assert.deepEqual(store.list('a').map((s) => s.project), ['blog'])
  const failing = revive.find('a')
  answer(undefined)
  assert.equal((await failing).searched, 'failed')
  server = 'two'
  assert.equal(revive.target('a', shop), undefined)
  assert.deepEqual([revive.list('a').searched, revive.list('a').files.map((row) => row.name)], [undefined, ['blog']])
})

test('띄우기 칸의 이미지가 지워졌다가 받아지면: 목록을 다시 읽기 전에 확인해도 찾는다. ID가 달라도 같다', async () => {
  const dir = box().top
  const image = (id: string) => ({ id, names: ['ghost:5'], size: 1, ports: [], volumes: [] })
  for (const again of ['sha256:old', 'sha256:new']) {
    let images = [image('sha256:old')]
    let reads = 0
    let ran = 0
    const compose = {
      images: async () => (reads++, { images }),
      runLook: async () => ({ volumes: new Map(), folders: new Map(), imageMissing: images.length === 0 })
    }
    const revive = createRevive({
      watch: () => ({ serverKey: () => 'one', view: () => ({ containers: [] }), run: async () => (ran++, { state: 'done' as const, id: 'c' }), compose: () => compose as never }),
      known: createKnownStacks({ path: join(dir, 'known.json'), max: 5, report: () => assert.fail() }),
      removed: createRemovedContainers({ path: join(dir, 'removed.json'), max: 5, report: () => assert.fail() }),
      places: () => at([])
    })
    const number = (await revive.images('a')).images[0]!.at
    const opened = await revive.form('a', number)
    assert.equal(opened.state, 'ok')
    // 지워졌고 화면은 그 목록을 읽었다
    images = []
    await revive.images('a')
    assert.equal((await revive.form('a', number, true)).state, 'failed')
    // 받았다. 확인이 목록을 다시 읽는 것보다 먼저 온다
    images = [image(again)]
    const checked = await revive.form('a', number, true)
    assert.equal(checked.state === 'ok' && checked.draft.check.imageMissing, false)
    const before = reads
    assert.deepEqual(await revive.start('a', number, { name: 'ghost', ports: [], mounts: [], env: [], networks: [], restart: 'no', command: '' }), { state: 'done', id: 'c' })
    assert.deepEqual([ran, reads], [1, before])
  }
})

test('찾는 글은 로그인한 계정의 권한으로 가고 명령 기록에 남는다', { skip }, async (t) => {
  const { top, put } = box()
  temporary(top)
  const file = put('app/compose.yml')
  const { reader, sudo, logged, connection } = await setup(t, { home: top, recording: true })
  const channel = await connection.channel('echo "$HOME"')
  const home = await new Promise<string>((resolve) => {
    let text = ''
    channel.on('data', (data: Buffer) => (text += data)).on('close', () => resolve(text.trim()))
    channel.stderr.resume()
  })
  // 진짜 홈이면 여기서 멈춘다
  assert.equal(home, top)
  const answer = await reader.find(composeFindScript(at(HOME()), []))
  assert.deepEqual(readFound(answer!)!.files, [file])
  assert.deepEqual(sudo.calls(), [])
  const entry = logged.find((one) => one.label === 'compose 파일 찾기')!
  assert.deepEqual([entry.requester, entry.risk, entry.result], ['user', 'read', 'ok'])
})

test('r44: 결과가 남아 있으면 [결과], 다 도는 줄에서도 재배포, 끊겨서 실패한 찾기는 다시 붙으면 한 번', () => {
  const row = { running: 1, total: 1, project: 'shop' }
  assert.deepEqual(reviveRow(row, undefined), { bring: false, button: false, redeploy: true })
  assert.deepEqual(reviveRow(row, 'done'), { bring: false, button: false, redeploy: true })
  assert.deepEqual(reviveRow(row, 'failed'), { bring: true, button: false, redeploy: true })
  assert.deepEqual(reviveRow({ running: 0, total: 0 }, 'running'), { bring: true, button: true, redeploy: false })
  assert.deepEqual(reviveRow({ ...row, missing: true }, 'failed'), { bring: false, button: false, redeploy: false })

  let cut = false
  const step = (off: boolean, searched: 'done' | 'failed' | undefined, searching = false): boolean => {
    const next = retryFind(cut, off, searched, searching)
    cut = next.cut
    return next.find
  }
  assert.equal(step(false, 'failed'), false)
  assert.equal(step(true, undefined, true), false)
  assert.equal(step(true, 'failed'), false)
  assert.equal(step(false, 'failed'), true)
  assert.equal(step(false, 'failed'), false)
  step(true, 'done')
  step(false, 'done')
  assert.equal(step(false, 'failed'), false)
})
