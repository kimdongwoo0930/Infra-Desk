// 꾸민 SFTP 서버: 끝없는 목록, 지어낸 이름, 망가진 답, 답 없음, 끊김, 거절, 바뀐 지문
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesAt, code, DIR, item, listing, ok, raw, sftpServer, STATUS, type ServerSftp } from '../helpers/files'
import { PASSWORD } from '../helpers/ssh-auth'
import { makeHome, makeKey } from '../helpers/ssh-practice'
import { until } from '../helpers/pool'

const names = (list: { entries: { name: string }[] }): string[] => list.entries.map((e) => e.name).sort()
const small = { entries: 50, ms: 5000, links: 10 }

test('다른 곳을 가리키는 이름은 버리고, 같은 이름은 하나만, UTF-8이 아닌 이름은 표시한다', async (t) => {
  const bad = ['', '.', '..', '../x', '/etc', 'a/b', 'n\0ul', 'x'.repeat(2000)]
  const ssh = await sftpServer(t, { sftp: listing([[...bad, 'ok', 'ok', 'bro\uFFFDken'].map((n) => item(n))]) })
  const { files, saved } = await filesAt(t, ssh.port)
  const list = ok(await files.list(saved.id, '/srv'))
  assert.deepEqual(names(list), ['bro\uFFFDken', 'ok'])
  assert.deepEqual(list.entries.map((e) => [e.path, e.unopenable]), [['/srv/ok', undefined], ['/srv/bro\uFFFDken', true]])
  assert.equal(list.truncated, false)
})

test('서버가 준 숫자가 범위를 벗어나면 0으로 둔다', async (t) => {
  const odd = { filename: 'odd', longname: '', attrs: { mode: 0o7_777_777, uid: 0xffffffff, gid: 1, size: 2 ** 60, atime: 0, mtime: 5 } }
  const ssh = await sftpServer(t, { sftp: listing([[odd]]) })
  const { files, saved } = await filesAt(t, ssh.port)
  const [entry] = ok(await files.list(saved.id, '/')).entries
  assert.deepEqual([entry!.path, entry!.mode, entry!.size, entry!.uid, entry!.modifiedAt], ['/odd', 0, 0, 0xffffffff, 5000])
})

for (const [label, batch] of [
  ['새 이름을 끝없이', (n: number) => [item(`f${n}`)]],
  ['버릴 이름만 끝없이', () => [item('..')]],
  ['빈 묶음만 끝없이', () => []]
] as const) {
  test(`끝나지 않는 목록(${label})은 상한에서 멈추고 넘었다고 알린다`, async (t) => {
    let closed = 0
    const ssh = await sftpServer(t, {
      sftp: (sftp) => {
        let n = 0
        sftp.on('OPENDIR', (id) => sftp.handle(id, Buffer.from('h')))
        sftp.on('READDIR', (id) => sftp.name(id, batch(n++) as never))
        sftp.on('CLOSE', (id) => (closed++, sftp.status(id, STATUS.OK)))
      }
    })
    const { files, saved } = await filesAt(t, ssh.port, { limits: small })
    const list = ok(await files.list(saved.id, '/srv'))
    assert.equal(list.truncated, true)
    assert.ok(list.entries.length <= small.entries)
    assert.equal(closed, 1)
  })
}

/** 첫 채널은 broken대로, 다음 채널은 멀쩡하게 답한다 */
const brokenOnce = (broken: (sftp: ServerSftp) => void) => {
  let channels = 0
  return { sftp: (sftp: ServerSftp) => (channels++ === 0 ? broken(sftp) : listing([[item('fine')]])(sftp)) }
}

const garbage = [
  ['모르는 종류', Buffer.from([0, 0, 0, 5, 222, 0, 0, 0, 0])],
  ['너무 긴 길이', Buffer.from([255, 255, 255, 255, 0])],
  ['길이 0', Buffer.from([0, 0, 0, 0])],
  ['잘린 NAME', Buffer.from([0, 0, 0, 9, 104, 0, 0, 0, 0, 0, 0, 255, 255])]
] as const

for (const [label, bytes] of garbage) {
  test(`망가진 답(${label})에 죽지 않고, 다음에는 새 채널로 읽는다`, async (t) => {
    const ssh = await sftpServer(t, brokenOnce((sftp) => {
      sftp.on('OPENDIR', () => {
        // 거듭 와도 듣는 곳이 있어야 한다
        for (let i = 0; i < 3; i++) raw(sftp, bytes)
      })
    }))
    const { files, saved } = await filesAt(t, ssh.port, { requestMs: 1000 })
    assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
    assert.deepEqual(names(ok(await files.list(saved.id, '/srv'))), ['fine'])
    // ssh2가 채널만 버리거나 연결까지 끊는다. 어느 쪽이든 한 번만 다시 맺는다
    assert.ok(ssh.logins() <= 2)
  })
}

test('목록이 아닌 답(성공 상태)을 보내도 실패로 끝난다', async (t) => {
  const ssh = await sftpServer(t, {
    sftp: (sftp) => {
      sftp.on('OPENDIR', (id, path) => (path === '/a' ? sftp.status(id, STATUS.OK) : sftp.handle(id, Buffer.from('h'))))
      sftp.on('READDIR', (id) => sftp.status(id, STATUS.OK))
      sftp.on('CLOSE', (id) => sftp.status(id, STATUS.OK))
      sftp.on('REALPATH', (id) => sftp.status(id, STATUS.OK))
    }
  })
  const { files, saved } = await filesAt(t, ssh.port)
  assert.equal(code(await files.list(saved.id, '/a')), 'failed')
  assert.equal(code(await files.list(saved.id, '/b')), 'failed')
  assert.equal(code(await files.home(saved.id)), 'failed')
})

test('답이 없으면 그 채널을 버리고 다음에 새로 연다', async (t) => {
  const ssh = await sftpServer(t, brokenOnce((sftp) => sftp.on('OPENDIR', () => {})))
  const { files, saved } = await filesAt(t, ssh.port, { requestMs: 200 })
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.deepEqual(names(ok(await files.list(saved.id, '/srv'))), ['fine'])
  assert.equal(ssh.channels.length, 2)
  assert.equal(ssh.logins(), 1)
})

test('읽는 중에 채널이 닫히면 바로 실패하고, 다음에 새로 연다', async (t) => {
  const ssh = await sftpServer(t, brokenOnce((sftp) => sftp.on('OPENDIR', () => sftp.end())))
  const { files, saved } = await filesAt(t, ssh.port)
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.deepEqual(names(ok(await files.list(saved.id, '/srv'))), ['fine'])
})

test('읽는 중에 연결이 끊기면 바로 실패하고, 다음에 다시 로그인한다', async (t) => {
  let channels = 0
  const ssh = await sftpServer(t, {
    sftp: (sftp, connection) => (channels++ === 0 ? sftp.on('OPENDIR', () => connection.end()) : listing([[item('fine')]])(sftp))
  })
  const { files, saved } = await filesAt(t, ssh.port)
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.equal(files.count(), 0)
  assert.deepEqual(names(ok(await files.list(saved.id, '/srv'))), ['fine'])
  assert.equal(ssh.logins(), 2)
})

test('SFTP를 주지 않는 서버는 따로 알리고 연결을 남기지 않는다. 스스로 다시 하지 않는다', async (t) => {
  const ssh = await sftpServer(t)
  const { files, saved } = await filesAt(t, ssh.port)
  const [a, b] = await Promise.all([files.home(saved.id), files.list(saved.id, '/srv')])
  assert.deepEqual([a, b].map(code), ['no-sftp', 'no-sftp'])
  assert.deepEqual(a.ok ? '' : a.message, '이 서버는 SFTP를 지원하지 않아요')
  assert.equal(files.count(), 0)
  await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  assert.equal(ssh.logins(), 1)
})

test('지문이 바뀐 서버에는 로그인하지 않고, 상태를 다시 보게 알린다', async (t) => {
  const ssh = await sftpServer(t, { sftp: listing([[item('x')]]) })
  const other = makeKey()
  const { files, saved, looked } = await filesAt(t, ssh.port, { home: makeHome(`[127.0.0.1]:${ssh.port} ${other.line}\n`) })
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.equal(ssh.logins(), 0)
  assert.equal(looked.length, 1)
  assert.ok(looked[0]?.kind === 'key-changed' || looked[0]?.kind === 'trust-needed', looked[0]?.kind)
})

test('동시에 여러 폴더를 읽어도 로그인은 한 번이고 채널도 하나다', async (t) => {
  const ssh = await sftpServer(t, { sftp: listing([[item('x')]]) })
  const { files, saved } = await filesAt(t, ssh.port)
  const all = await Promise.all(['/a', '/b', '/c', '/d', '/e'].map((path) => files.list(saved.id, path)))
  assert.ok(all.every((r) => r.ok))
  assert.equal(ok(await files.home(saved.id)), '/home/practice')
  assert.deepEqual([ssh.logins(), ssh.channels.length], [1, 1])
})

test('쓰지 않으면 닫고, 다음에 읽으면 다시 맺는다. 읽는 중에는 닫지 않는다', async (t) => {
  let delay = 0
  const ssh = await sftpServer(t, {
    sftp: (sftp) => {
      sftp.on('OPENDIR', (id) => setTimeout(() => sftp.status(id, STATUS.PERMISSION_DENIED), delay))
      sftp.on('REALPATH', (id) => sftp.name(id, [item('/root', DIR)] as never))
    }
  })
  const { files, saved } = await filesAt(t, ssh.port, { idleMs: () => 100 })
  ok(await files.home(saved.id))
  await until(() => files.count() === 0 && ssh.sockets.size === 0, '쉬면 닫힘')
  delay = 400
  assert.equal(code(await files.list(saved.id, '/a')), 'permission')
  assert.equal(ssh.logins(), 2)
})

test('서버를 지우거나 로그인에 쓰는 것을 바꾸면 닫고, 이름만 바꾸면 그대로 둔다', async (t) => {
  const ssh = await sftpServer(t, { sftp: listing([[item('x')]]) })
  const { files, saved, data } = await filesAt(t, ssh.port)
  ok(await files.home(saved.id))
  const edit = async (more: object) => ok(await data.servers.update(saved.id, { ...data.servers.get(saved.id)!, ...more }))
  await edit({ name: 'renamed' })
  files.serversChanged()
  assert.equal(files.count(), 1)
  await edit({ user: 'someone-else' })
  files.serversChanged()
  assert.equal(files.count(), 0)
  await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  // 저장한 비밀번호는 사용자 이름에 묶여 있어 다시 적는다
  await edit({ user: saved.user, password: PASSWORD })
  ok(await files.home(saved.id))
  await data.servers.remove(saved.id)
  files.serversChanged()
  assert.equal(files.count(), 0)
  await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  assert.equal(code(await files.home(saved.id)), 'failed')
})

test('로그인하는 중에 닫으면 남는 연결이 없다', async (t) => {
  const ssh = await sftpServer(t, { sftp: listing([[item('x')]]) }, { onNone: () => true })
  const { files, saved } = await filesAt(t, ssh.port)
  const waiting = files.home(saved.id)
  await until(() => ssh.logins() === 1, '로그인 시도')
  files.closeAll()
  assert.equal(code(await waiting), 'failed')
  await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  assert.equal(files.count(), 0)
})
