// 꾸민 SFTP 서버: 끝없는 목록, 지어낸 이름, 망가진 답, 답 없음, 끊김, 거절, 바뀐 지문
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import v8 from 'node:v8'
import vm from 'node:vm'
import type ssh2 from 'ssh2'
import { filesAt, attrs, code, DIR, FILE, item, listing, ok, raw, sftpServer, STATUS, type ServerSftp } from '../helpers/files'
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
    // 망가진 채널의 연결은 버리고 한 번만 다시 맺는다
    assert.equal(ssh.logins(), 2)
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

test('답이 없으면 그 연결을 버리고 다음에 새로 맺는다', async (t) => {
  const ssh = await sftpServer(t, brokenOnce((sftp) => sftp.on('OPENDIR', () => {})))
  const { files, saved } = await filesAt(t, ssh.port, { requestMs: 200 })
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.deepEqual(names(ok(await files.list(saved.id, '/srv'))), ['fine'])
  assert.equal(ssh.channels.length, 2)
  assert.equal(ssh.logins(), 2)
  await until(() => ssh.sockets.size === 1, '앞의 연결이 닫힘')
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

/** 서버가 채널을 닫아 달라는 말을 듣지 않는다 */
function deaf(connection: ssh2.Connection): void {
  const protocol = (connection as unknown as { _protocol: { channelEOF: () => void; channelClose: () => void } })._protocol
  protocol.channelEOF = () => {}
  protocol.channelClose = () => {}
}

test('망가진 채널에 200MB까지 더 보내려 해도 연결을 끊어서 쌓이지 않는다', async (t) => {
  v8.setFlagsFromString('--expose-gc')
  const collect = vm.runInNewContext('gc') as () => void
  const held = (): number => (collect(), process.memoryUsage().arrayBuffers)
  const chunk = Buffer.alloc(32 * 1024)
  let sent = 0
  let stopped = false
  const ssh = await sftpServer(t, {
    sftp: (sftp, connection) => {
      sftp.on('OPENDIR', () => {
        deaf(connection)
        // 길이를 2GiB로 속인 뒤에 쉬지 않고 보낸다
        raw(sftp, Buffer.from([0x7f, 0xff, 0xff, 0xff, 101]))
        void (async () => {
          while (sent < 200 * 1024 * 1024 && ssh.sockets.size > 0) {
            for (let i = 0; i < 32; i++, sent += chunk.length) raw(sftp, chunk)
            await sleep(5)
          }
          stopped = true
        })()
      })
    }
  })
  const { files, saved } = await filesAt(t, ssh.port, { requestMs: 1000 })
  const before = held()
  assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  await until(() => stopped, '보내기가 멈춤', 20_000)
  // 서버 쪽이 보내려던 묶음도 같은 프로세스에 있다. 비워질 때까지 잠깐
  await sleep(200)
  collect()
  const grown = held() - before
  t.diagnostic(`보낸 것 ${Math.round(sent / 1024 / 1024)}MB, 남은 것 ${Math.round(grown / 1024 / 1024)}MB`)
  assert.ok(grown < 40 * 1024 * 1024, `${grown}`)
  assert.equal(ssh.sockets.size, 0)
})

test('[다시 시도]를 되풀이해도 파일 연결은 하나다', async (t) => {
  const ssh = await sftpServer(t, {
    sftp: (sftp) => sftp.on('OPENDIR', () => raw(sftp, Buffer.from([0, 0, 0, 0])))
  })
  const { files, saved } = await filesAt(t, ssh.port)
  for (let i = 0; i < 5; i++) assert.equal(code(await files.list(saved.id, '/srv')), 'failed')
  assert.equal(files.count(), 0)
  await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  const together = await Promise.all(Array.from({ length: 5 }, () => files.list(saved.id, '/srv')))
  assert.ok(together.every((r) => code(r) === 'failed'))
  assert.equal(ssh.logins(), 6)
})

test('느린 회선: 요청 하나가 시간 제한보다 늦게 와도, 답이 이어지는 동안은 연결을 끊지 않는다', async (t) => {
  // 1KB를 50ms마다(초당 20KB). 16개를 한꺼번에 청하면 마지막 것은 0.8초 뒤에 온다
  const content = Buffer.from('a'.repeat(1023).concat('\n').repeat(40))
  let line = Promise.resolve()
  const ssh = await sftpServer(t, {
    sftp: (sftp) => {
      const file = { ...attrs(FILE), size: content.length }
      sftp.on('STAT', (id) => sftp.attrs(id, file))
      sftp.on('FSTAT', (id) => sftp.attrs(id, file))
      sftp.on('OPEN', (id) => sftp.handle(id, Buffer.from('h')))
      sftp.on('CLOSE', (id) => sftp.status(id, STATUS.OK))
      sftp.on('READ', (id, _handle, offset, length) => {
        line = line.then(() => sleep(50)).then(() => {
          if (offset >= content.length) sftp.status(id, STATUS.EOF)
          else sftp.data(id, content.subarray(offset, offset + length))
        })
      })
    }
  })
  const { files, saved } = await filesAt(t, ssh.port, { requestMs: 300, readLimits: { chunk: 1024, parallel: 16 } })
  const opened = ok(await files.read(saved.id, '/srv/a'))
  assert.equal(opened.content.kind, 'whole')
  assert.equal(ssh.logins(), 1)
})

test('FIFO, 장치, 소켓과 그것을 가리키는 링크는 열 수 없는 종류로 알린다', async (t) => {
  const modes = { fifo: 0o010644, char: 0o020644, block: 0o060644, socket: 0o140644, plain: FILE, bare: 0o644, link: 0o120777 }
  const ssh = await sftpServer(t, {
    sftp: (sftp) => {
      listing([Object.entries(modes).map(([name, mode]) => item(name, mode))].map((batch) => batch))(sftp)
      sftp.removeAllListeners('STAT')
      sftp.on('STAT', (id, path) => sftp.attrs(id, attrs(path.endsWith('/link') ? modes.fifo : DIR)))
    }
  })
  const { files, saved } = await filesAt(t, ssh.port)
  const kinds = Object.fromEntries(ok(await files.list(saved.id, '/dev')).entries.map((e) => [e.name, e.linkTo ? `${e.kind}>${e.linkTo}` : e.kind]))
  assert.deepEqual(kinds, { fifo: 'other', char: 'other', block: 'other', socket: 'other', plain: 'file', bare: 'file', link: 'link>other' })
})

for (const [label, text] of [['영어', 'Welcome to practice\n'], ['한글', '어서 오세요\n'], ['빈 줄', '\n'], ['긴 글', 'x'.repeat(100_000)]] as const) {
  test(`셸 설정이 글(${label})을 찍는 서버는 까닭을 알리고 연결을 남기지 않는다`, async (t) => {
    const ssh = await sftpServer(t, { sftp: (sftp) => raw(sftp, Buffer.from(text.slice(0, 30_000))) })
    const { files, saved } = await filesAt(t, ssh.port)
    const result = await files.home(saved.id)
    assert.deepEqual([code(result), result.ok ? '' : result.message], ['noisy', '서버의 셸 설정이 글을 찍어서 파일을 볼 수 없어요'])
    assert.equal(files.count(), 0)
    await until(() => ssh.sockets.size === 0, '연결이 닫힘')
  })
}
