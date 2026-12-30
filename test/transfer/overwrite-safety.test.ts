// 덮어쓰기의 임시 폴더, 다시 붙지 않기, 앞의 덮어쓰기와 겹치기. 진짜 sshd 상자에서만
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { namesUnder } from '../helpers/tree'
import { boxed } from './setup'
import { stops } from './stuck'

const mode = (path: string): number => statSync(path).mode & 0o7777

for (const trap of ['내 다른 폴더', '그 폴더 자신'] as const) {
  test(`임시 폴더의 이름이 남이 쓸 수 있는 곳(${trap})으로 가는 링크가 되면 아무것도 덮지 않고 권한도 바꾸지 않는다`, { skip: skipBoxed }, async (t) => {
    const s = await boxed(t, { uploadParallel: 1 }, { slow: { rate: 1_000_000 } })
    const shared = s.at('www')
    const mine = join(s.server.box, 'my-project')
    const pick = join(s.into, 'pick')
    for (const folder of [shared, mine, pick, join(shared, 'pick')]) mkdirSync(folder)
    chmodSync(shared, 0o775)
    chmodSync(mine, 0o775)
    for (const name of ['f0', 'f1']) {
      writeFileSync(join(pick, name), 'n'.repeat(1_500_000))
      writeFileSync(join(shared, 'pick', name), 'old')
    }
    const look = ok(await s.transfers.lookUpload(s.id, shared, [pick]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? ('merge' as const) : ('overwrite' as const) }))))
    const holding = (): string | undefined => readdirSync(shared).find((name) => name.startsWith('.infradesk-') && statSync(join(shared, name)).isDirectory() && readdirSync(join(shared, name)).length === 2)
    // 둘 다 생긴 뒤에 바꾼다. 이름을 바꾸는 틈에 둘째를 열면 그 폴더가 없어서 다른 까닭이 먼저 적힌다
    await until(() => holding() !== undefined, '임시 파일 둘이 생김')
    const name = holding()!
    renameSync(join(shared, name), join(shared, '.moved'))
    symlinkSync(trap === '내 다른 폴더' ? mine : '.', join(shared, name))
    const [line] = await s.settled()
    for (const file of ['f0', 'f1']) assert.equal(readFileSync(join(shared, 'pick', file), 'utf8'), 'old')
    assert.equal(mode(shared), 0o775)
    assert.equal(mode(mine), 0o775)
    assert.equal(line!.state, 'stopped')
    assert.match(line!.message!, /임시 폴더가 바뀌어서/)
  })
}

for (const how of ['지움', '주소를 바꿈', '끊김', '덮어쓰는 중에 끊김'] as const) {
  test(`덮어쓰는 업로드 중에 서버가 ${how}: 치우려고 다시 로그인하지 않는다`, { skip: skipBoxed }, async (t) => {
    const s = await boxed(t, {}, { bin: true, slow: { rate: 1_000_000 } })
    const writing = how === '덮어쓰는 중에 끊김'
    // 덮어쓰는 글이 도는 동안을 늘린다
    mkdirSync(join(s.server.box, 'bin'), { recursive: true })
    writeFileSync(join(s.server.box, 'bin', 'cat'), '#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\n/bin/sleep 1\nexec /bin/cat "$@"\n', { mode: 0o755 })
    const files = writing ? ['f0'] : ['f0', 'f1', 'f2']
    for (const name of files) {
      writeFileSync(join(s.into, name), 'n'.repeat(writing ? 100 : 1_000_000))
      writeFileSync(s.at(name), 'old')
    }
    const look = ok(await s.transfers.lookUpload(s.id, s.at(), files.map((name) => join(s.into, name))))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
    if (writing) await until(() => s.transfers.list()[0]!.finishing === true, '덮어쓰는 중')
    else await until(() => readdirSync(s.at()).some((name) => name.startsWith('.infradesk-')), '올리는 중')
    await new Promise((done) => setTimeout(done, 300))
    const before = s.proxy!.accepted()
    if (how === '지움') assert.ok((await s.data.servers.remove(s.id)).ok)
    else if (how === '주소를 바꿈') assert.ok((await s.data.servers.update(s.id, s.draft(s.proxy!.port, { host: 'localhost', user: userInfo().username }, s.data.servers.get(s.id)!.auth))).ok)
    else s.proxy!.cut()
    if (how === '지움' || how === '주소를 바꿈') s.transfers.serversChanged()
    await new Promise((done) => setTimeout(done, 2500))
    assert.equal(s.proxy!.accepted(), before)
    assert.equal(s.transfers.running(), 0)
  })
}

/** 느린 디스크의 큰 파일 흉내: slow가 있으면 앞을 쓰고 쉬었다가 나머지를 쓴다 */
for (const [how, wait, maxMs] of [['끝나면 그다음에 덮는다', 2, 30_000], ['끝나지 않으면 손대지 않는다', 6, 1500]] as const) {
  test(`끊긴 덮어쓰기가 서버에서 아직 돌 때 같은 파일을 다시 올리면 ${how}`, { skip: skipBoxed }, async (t) => {
    const s = await boxed(t, { replaceWait: { pollMs: 200, maxMs } }, { bin: true, slow: {} })
    const slow = join(s.server.box, 'slow')
    mkdirSync(join(s.server.box, 'bin'), { recursive: true })
    writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${slow}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; /bin/sleep ${wait}; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
    const local = join(s.into, 'conf')
    const target = s.at('conf')
    const send = async (text: string): Promise<void> => {
      writeFileSync(local, text)
      const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
      ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
    }
    writeFileSync(target, 'old')
    writeFileSync(slow, '')
    await send('A'.repeat(3000))
    await until(() => s.transfers.list()[0]?.finishing === true && statSync(target).size === 1000, '앞의 것이 쓰는 중')
    s.proxy!.cut()
    await until(() => s.transfers.running() === 0, '끊김')
    rmSync(slow)
    await send('B'.repeat(3000))
    const [, second] = await s.settled()
    // 앞의 것이 마저 쓴 뒤에는 내용이 바뀐 것이라 묻고, 끝나지 않으면 그렇게 말한다. 어느 쪽도 섞이지 않는다
    if (maxMs > wait * 1000) assert.deepEqual([second!.state, second!.ask?.kind], ['asking', 'target'])
    else {
      assert.equal(second!.state, 'stopped')
      assert.match(second!.message!, /앞의 덮어쓰기가 서버에서 아직/)
    }
    await until(() => !namesUnder(s.at()).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
    assert.equal(readFileSync(target, 'utf8'), 'A'.repeat(3000))
    if (maxMs > wait * 1000) {
      await send('C'.repeat(10))
      const third = (await s.settled()).at(-1)!
      assert.equal(third.state, 'done')
      assert.equal(readFileSync(target, 'utf8'), 'C'.repeat(10))
    }
  })
}

/** slow가 있는 동안 덮어쓰기의 cat이 앞을 쓰고 쉰다 */
function slowCat(box: string, seconds: number): { on(): void; off(): void } {
  const slow = join(box, 'slow')
  mkdirSync(join(box, 'bin'), { recursive: true })
  writeFileSync(join(box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${slow}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; /bin/sleep ${seconds}; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  return { on: () => writeFileSync(slow, ''), off: () => rmSync(slow) }
}

test('두 파일을 한 명령으로 덮다 끊기면, 아직 차례가 아닌 둘째도 다시 올릴 때 기다린다', { skip: skipBoxed }, async (t) => {
  const s = await boxed(t, { replaceWait: { pollMs: 200, maxMs: 30_000 } }, { bin: true, slow: {} })
  const cat = slowCat(s.server.box, 2)
  const send = async (names: string[], text: string, looked = (): void => {}): Promise<void> => {
    for (const name of names) writeFileSync(join(s.into, name), text)
    const look = ok(await s.transfers.lookUpload(s.id, s.at(), names.map((name) => join(s.into, name))))
    looked()
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  }
  for (const name of ['gate', 'first', 'second']) writeFileSync(s.at(name), 'old')
  cat.on()
  // 둘이 다 올라오는 때는 제각각이다. 앞의 덮어쓰기가 도는 동안 모아, 한 명령에 묶이게 한다
  await send(['gate'], 'G'.repeat(3000))
  await until(() => s.transfers.list()[0]?.finishing === true, '앞의 것을 덮는 중')
  await send(['first', 'second'], 'A'.repeat(3000))
  // 둘 다 명령에 들어간 뒤에 끊는다
  // 명령에 담기는 차례는 다 올라온 차례라, 어느 것이 앞인지는 때마다 다르다. 쓰는 중인 것이 앞이다
  const pair = ['first', 'second']
  await until(() => s.transfers.list().slice(1).every((line) => line.finishing === true) && pair.some((name) => statSync(s.at(name)).size === 1000), '앞의 파일을 쓰는 중')
  const front = pair.find((name) => statSync(s.at(name)).size === 1000)!
  const back = pair.find((name) => name !== front)!
  s.proxy!.cut()
  await until(() => s.transfers.running() === 0, '끊김')
  cat.off()
  await send([back], 'B'.repeat(3000), () => assert.equal(readFileSync(s.at(back), 'utf8'), 'old', '보기 전에 뒤의 것이 이미 덮였다. 시험의 준비가 안 된 것'))
  const lines = await s.settled()
  // 앞의 것이 마저 덮은 뒤라 내용이 바뀐 것이고, 덮지 않는다
  assert.deepEqual([lines.at(-1)!.state, lines.at(-1)!.ask?.kind], ['asking', 'target'])
  await until(() => !namesUnder(s.at()).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  assert.deepEqual(['first', 'second'].map((name) => readFileSync(s.at(name), 'utf8')), ['A'.repeat(3000), 'A'.repeat(3000)])
})

test('결과를 못 받은 뒤에 서버의 주소를 고쳐도, 앞의 글이 끝났으면 그 파일을 다시 덮는다', { skip: skipBoxed }, async (t) => {
  const s = await boxed(t, { replaceWait: { pollMs: 100, maxMs: 1500 } }, { bin: true, slow: {} })
  const cat = slowCat(s.server.box, 1)
  const send = async (text: string): Promise<void> => {
    writeFileSync(join(s.into, 'conf'), text)
    const look = ok(await s.transfers.lookUpload(s.id, s.at(), [join(s.into, 'conf')]))
    ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  }
  writeFileSync(s.at('conf'), 'old')
  cat.on()
  await send('A'.repeat(3000))
  await until(() => s.transfers.list()[0]?.finishing === true && statSync(s.at('conf')).size === 1000, '쓰는 중')
  s.proxy!.cut()
  await until(() => s.transfers.running() === 0, '끊김')
  cat.off()
  await until(() => !namesUnder(s.at()).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  // 같은 연습용 sshd를 다른 이름으로. 지문은 확인을 거쳐 다시 적힌 것으로
  const { groupId, name, port, user, auth, source } = s.data.servers.get(s.id)!
  assert.ok((await s.data.servers.update(s.id, { groupId, name, port, user, auth, source, host: 'localhost' })).ok)
  s.transfers.serversChanged()
  const known = join(s.home, '.ssh', 'known_hosts')
  writeFileSync(known, readFileSync(known, 'utf8').replaceAll('[127.0.0.1]', '[localhost]'))
  await send('B'.repeat(10))
  const last = (await s.settled()).at(-1)!
  assert.deepEqual([last.state, last.message], ['done', undefined])
  assert.equal(readFileSync(s.at('conf'), 'utf8'), 'B'.repeat(10))
})

// 덮다 만 줄은 앞의 덮어쓰기가 끝나기를 기다리는 동안 [취소]·서버 고치기가 올 수 있다. 새 파일이 있는 자리는 그래도 알린다
for (const how of ['취소', '모두 취소', '서버 주소 고침'] as const) {
  test(`덮다 만 줄을 확인하는 동안 ${how}해도 새 파일이 있는 자리를 알린다`, { skip: skipBoxed }, async (t) => {
    const s = await boxed(t, { replaceWait: { pollMs: 100, maxMs: 8000 } }, { bin: true, slow: {} })
    const slow = join(s.server.box, 'slow')
    mkdirSync(join(s.server.box, 'bin'), { recursive: true })
    writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${slow}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; while [ -e "${slow}" ]; do /bin/sleep 0.05; done; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
    const line = () => s.transfers.list().at(-1)!
    writeFileSync(s.at('conf'), 'O'.repeat(5000))
    writeFileSync(join(s.into, 'conf'), 'N'.repeat(5000))
    writeFileSync(slow, '')
    const look = ok(await s.transfers.lookUpload(s.id, s.at(), [join(s.into, 'conf')]))
    ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
    await until(() => statSync(s.at('conf')).size === 1000, '쓰는 중')
    s.proxy!.cut()
    await stops(() => line().state === 'paused', '멈춤')
    s.transfers.resume(line().id)
    await until(() => line().state === 'running', '확인 중')
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (how === '취소') s.transfers.cancel(line().id)
    else if (how === '모두 취소') s.transfers.cancelAll(s.id)
    else {
      const { groupId, name, port, user, auth, source } = s.data.servers.get(s.id)!
      assert.ok((await s.data.servers.update(s.id, { groupId, name, port, user, auth, source, host: 'localhost' })).ok)
      s.transfers.serversChanged()
    }
    await until(() => line().state === 'stopped' && /새 파일/.test(line().message ?? ''), '새 파일의 자리', 10_000)
    assert.match(line().message!, /\.infradesk-[0-9a-f]{24}/)
    rmSync(slow)
    await until(() => !namesUnder(s.at()).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  })
}
