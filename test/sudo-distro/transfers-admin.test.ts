// 관리자 권한 업로드·다운로드를 진짜 sudo로. root의 파일을 만들고 덮는 시험이라 버려지는 컨테이너에서만 돈다
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { code, ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { slowProxy } from '../helpers/slow-proxy'
import { tempDir } from '../helpers/temp'
import { transfersAt } from '../transfer/setup'
import { CI, linux, put, root, SERVER_HOSTKEY, SERVER_KEY, SERVER_PORT, SUDO_PASSWORD } from './at'

const skip = CI !== 'true' || !linux

async function ready(t: TestContext, user: 'idadmin' | 'idnopass' = 'idadmin') {
  const proxy = await slowProxy(t, Number(SERVER_PORT), {})
  const admin = createAdmin({ sudo: 'sudo', log: { record: () => {} } })
  t.after(() => admin.forgetAll())
  const s = await transfersAt(t, proxy.port, `[127.0.0.1]:${proxy.port} ${SERVER_HOSTKEY}\n`, { kind: 'key-path', path: SERVER_KEY! }, { admin, idleMs: () => 60_000 }, user)
  const pc = realpathSync(tempDir())
  const unlock = async (): Promise<void> => {
    if (user !== 'idadmin') return
    const server = s.data.servers.get(s.id)!
    const made = await s.connect(server, new AbortController().signal)
    assert.ok(made.ok)
    t.after(() => made.connection.close())
    await admin.unlock(server, made.connection, Buffer.from(SUDO_PASSWORD))
  }
  /** 못 쓰는 폴더에 올린다: need-admin, 비밀번호, 다시 훑기. 같은 이름은 합치고 덮는다 */
  const up = async (folder: string, ...names: string[]) => {
    assert.equal(code(await s.transfers.lookUpload(s.id, folder, names.map((name) => join(pc, name)))), 'need-admin')
    await unlock()
    const look = ok(await s.transfers.lookAsAdmin(s.id))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? ('merge' as const) : ('overwrite' as const) }))))
    return (await s.settled()).at(-1)!
  }
  return { ...s, proxy, admin, pc, unlock, up }
}

for (const user of ['idadmin', 'idnopass'] as const) {
  test(`${user}: /etc의 새 폴더에 올리면 주인은 root이고 남이 쓰지 못한다. root의 파일을 덮으면 주인·권한·inode가 그대로다`, { skip }, async (t) => {
    const s = await ready(t, user)
    root('rm -rf /etc/idr-new /srv/idr-up; mkdir -p /srv/idr-up; printf old > /srv/idr-up/conf; chmod 640 /srv/idr-up/conf')
    mkdirSync(join(s.pc, 'idr-new'))
    writeFileSync(join(s.pc, 'idr-new', 'a'), 'a', { mode: 0o666 })
    writeFileSync(join(s.pc, 'conf'), 'new content')
    const made = await s.up('/etc', 'idr-new')
    assert.deepEqual([made.state, made.message], ['done', undefined])
    assert.equal(root("stat -c '%U' /etc/idr-new /etc/idr-new/a; stat -c %A /etc/idr-new /etc/idr-new/a | grep -c '^.....w\\|^........w' || true"), 'root\nroot\n0\n')

    const before = root("stat -c '%i %U %a' /srv/idr-up/conf")
    const covered = await s.up('/srv/idr-up', 'conf')
    assert.deepEqual([covered.state, covered.message], ['done', undefined])
    assert.equal(root("stat -c '%i %U %a' /srv/idr-up/conf; cat /srv/idr-up/conf; echo; ls -A /srv/idr-up"), `${before}new content\nconf\n`)
  })
}

test('root만 읽는 폴더의 파일은 관리자로 받고 나만 읽게 둔다', { skip }, async (t) => {
  const s = await ready(t)
  put('/srv/secret/key', 'root only')
  assert.equal(code(await s.transfers.look(s.id, ['/srv/secret/key'])), 'need-admin')
  await s.unlock()
  const look = ok(await s.transfers.lookAsAdmin(s.id))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await s.settled()
  assert.equal(readFileSync(join(s.into, 'key'), 'utf8'), 'root only')
  assert.equal(statSync(join(s.into, 'key')).mode & 0o777, 0o600)
})

test('다른 계정(www-data 같은)이 주인인 폴더에는 관리자 권한으로 올리지 않고, /etc/passwd는 덮지 않는다', { skip }, async (t) => {
  const s = await ready(t)
  root('rm -rf /srv/idr-www; mkdir /srv/idr-www; chown nobody /srv/idr-www; chmod 755 /srv/idr-www')
  writeFileSync(join(s.pc, 'page'), 'page')
  assert.equal(code(await s.transfers.lookUpload(s.id, '/srv/idr-www', [join(s.pc, 'page')])), 'permission')
  assert.equal(root('ls -A /srv/idr-www'), '')

  writeFileSync(join(s.pc, 'passwd'), 'broken')
  const before = root('cksum < /etc/passwd')
  const line = await s.up('/etc', 'passwd')
  assert.deepEqual([line.state, line.message], ['stopped', '서버가 켜지지 않거나 다시 들어갈 수 없게 될 수 있어서 앱에서는 덮어쓰지 않아요'])
  assert.equal(root('cksum < /etc/passwd'), before)
})

test('덮어쓰는 중에 연결이 끊겨도 서버에서 끝까지 한다(sudo가 pty를 두어도)', { skip, timeout: 60_000 }, async (t) => {
  const s = await ready(t)
  // root의 글은 /usr/bin의 cat을 먼저 찾는다. 담기 전에 잠깐 멈추는 것으로 바꿔 둔다.
  // put은 cat으로 쓴다. 진짜 cat을 옮기기 전에 부른다
  put(
    '/srv/idr-cat',
    ['#!/bin/sh', 'if [ $# -eq 0 ]; then [ ! -e /srv/idr-slow ] || sleep 4; exec dd 2>/dev/null; fi', 'for f; do [ "$f" = -- ] || dd if="$f" 2>/dev/null; done', ''].join('\n')
  )
  // 되돌리기는 cat을 쓰지 않고, 옮기지 못했으면 진짜 cat을 지우지 않는다
  t.after(() => void root('rm -f /srv/idr-slow; if [ -e /usr/bin/cat.idr-kept ]; then mv -f /usr/bin/cat.idr-kept /usr/bin/cat; elif grep -q idr-slow /usr/bin/cat 2>/dev/null; then rm -f /usr/bin/cat; fi'))
  root('rm -f /srv/idr-slow; [ ! -e /usr/bin/cat ] || mv /usr/bin/cat /usr/bin/cat.idr-kept')
  root('cp /srv/idr-cat /usr/bin/cat; chmod 755 /usr/bin/cat; rm -rf /srv/idr-up; mkdir -p /srv/idr-up; printf old > /srv/idr-up/conf; : > /srv/idr-slow')
  writeFileSync(join(s.pc, 'conf'), 'A'.repeat(5000))
  assert.equal(code(await s.transfers.lookUpload(s.id, '/srv/idr-up', [join(s.pc, 'conf')])), 'need-admin')
  await s.unlock()
  const look = ok(await s.transfers.lookAsAdmin(s.id))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  await until(() => root('wc -c < /srv/idr-up/conf').trim() === '0', '비우고 담기 직전', 20_000)
  s.proxy.cut()
  await until(() => root('wc -c < /srv/idr-up/conf').trim() === '5000', '끝까지 담음', 20_000)
})
