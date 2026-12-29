// 파일 작업을 관리자 권한으로. 상자 밖에 쓰지 못하는 sshd에서 가짜 sudo(절대 경로)만 쓴다. 가짜 sudo는 권한을 올리지 않고,
// 비밀번호가 맞으면 vault의 쓰기를 연다. 그래서 "그냥은 거절, 관리자로는 됨"이 된다. 맥에서만
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { boxedSshd, skipBoxed } from '../helpers/boxed-sshd'
import { fakeSudo } from '../helpers/fake-sudo'
import { code, filesAt, ok } from '../helpers/files'
import { fakeCommand } from '../helpers/fake-command'

const skip = skipBoxed || process.platform !== 'darwin'
const PASSWORD = 'MARK-work-sudo-pass'

async function practice(t: TestContext) {
  const server = await boxedSshd(t, { bin: true })
  // 맥의 보호로 보지 않게 리눅스인 척한다
  mkdirSync(join(server.box, 'bin'))
  fakeCommand(join(server.box, 'bin', 'uname'), 'echo Linux\n')
  // 가짜가 불린 것을 적어야 해서 상자 안에 둔다
  mkdirSync(join(server.box, 'sudo'))
  const sudo = fakeSudo('password', PASSWORD, join(server.box, 'sudo'))
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, sudo: sudo.path }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const id = made.saved.id
  const vault = join(server.box, 'vault')
  mkdirSync(vault)
  const at = (...names: string[]): string => join(vault, ...names)
  sudo.hook(`chmod -R u+rwX '${vault}'\n`)
  const shut = (...paths: string[]): void => {
    for (const path of paths.length ? paths : [vault]) chmodSync(path, 0o500)
  }
  // 임시 폴더를 지울 수 있게
  t.after(() => {
    if (existsSync(server.box)) execFileSync('chmod', ['-R', 'u+rwX', server.box])
  })
  return { ...made, id, box: server.box, vault, at, shut, sudo, work: made.files.work, unlock: () => made.files.unlock(id, PASSWORD) }
}

test('만들기, 이름 바꾸기, 붙여넣기: 권한이 없을 때만 need-admin이고, 그러라고 하면 관리자 권한으로', { skip }, async (t) => {
  const s = await practice(t)
  writeFileSync(s.at('conf'), 'a\n')
  writeFileSync(join(s.box, 'mine'), 'm\n')
  s.shut()
  assert.equal(code(await s.work.create(s.id, s.vault, 'new', 'file')), 'need-admin')
  assert.equal(code(await s.work.rename(s.id, s.at('conf'), 'other')), 'need-admin')
  assert.equal(code(await s.work.paste(s.id, join(s.box, 'mine'), s.vault, 'new')), 'need-admin')
  assert.deepEqual(readdirSync(s.vault), ['conf'])
  assert.equal(s.sudo.received().length, 0)
  ok(await s.unlock())
  assert.equal(ok(await s.files.sudoAsks(s.id, s.vault, true)).confirmed, false)

  assert.equal(ok(await s.work.create(s.id, s.vault, 'new', 'file', true)), s.at('new'))
  assert.deepEqual(ok(await s.files.sudoAsks(s.id, s.vault, true)), { password: false, confirmed: true })
  // 저장의 확인과 섞이지 않는다
  assert.equal(ok(await s.files.sudoAsks(s.id, s.vault)).confirmed, false)
  s.shut()
  assert.equal(ok(await s.work.rename(s.id, s.at('conf'), 'other', true)).to, s.at('other'))
  s.shut()
  assert.equal(ok(await s.work.paste(s.id, join(s.box, 'mine'), s.vault, 'new', true)), s.at('mine'))
  assert.equal(readFileSync(s.at('mine'), 'utf8'), 'm\n')
  assert.deepEqual(readdirSync(s.vault).sort(), ['mine', 'new', 'other'])
  assert.ok(s.logged.some((entry) => JSON.stringify(entry).includes('관리자 권한으로 복사')))
  assert.ok(!JSON.stringify(s.logged).includes(PASSWORD))
})

test('남이 바꿀 수 있는 폴더에서는 관리자 권한으로 하지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  const open = join(s.box, 'open')
  mkdirSync(join(open, 'inner'), { recursive: true })
  writeFileSync(join(open, 'inner', 'conf'), 'a')
  chmodSync(open, 0o777)
  writeFileSync(join(s.box, 'mine'), 'm')
  ok(await s.unlock())
  const inner = join(open, 'inner')
  for (const result of [
    await s.work.create(s.id, inner, 'x', 'file', true),
    await s.work.rename(s.id, join(inner, 'conf'), 'y', true),
    await s.work.paste(s.id, join(s.box, 'mine'), inner, 'new', true),
    await s.work.paste(s.id, join(inner, 'conf'), s.box, 'new', true),
    await s.work.removeLook(s.id, [join(inner, 'conf')], true)
  ]) assert.equal(code(result), 'unsafe-folder')
  // 걸린 폴더를 말한다
  const said = await s.work.create(s.id, inner, 'x', 'file', true)
  assert.equal(!said.ok && said.message, `위의 폴더(${open})를 남이 바꿀 수 있어서 관리자 권한으로 하지 않았어요`)
  assert.deepEqual([readdirSync(inner), existsSync(join(s.box, 'conf'))], [['conf'], false])
})

test('삭제: 세는 것부터 관리자 권한. 링크는 링크만 지운다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('doomed', 'sub', '.hidden'), { recursive: true })
  mkdirSync(join(s.box, 'keep'))
  writeFileSync(join(s.box, 'keep', 'precious'), 'p')
  for (const name of ['-rf', "$(id) ' \" ;", '..dots', '.x', 'line\nbreak\n', 'sp ace', '*']) {
    writeFileSync(s.at('doomed', name), 'x')
    writeFileSync(s.at('doomed', 'sub', '.hidden', name), 'x')
    mkdirSync(s.at('doomed', `d${name}`))
  }
  symlinkSync(join(s.box, 'keep'), s.at('doomed', 'link'))
  symlinkSync(join(s.box, 'keep'), s.at('doomed', 'sub', '.link'))
  writeFileSync(s.at('one'), 'x')
  s.shut()
  assert.equal(code(await s.work.removeLook(s.id, [s.at('doomed'), s.at('one')])), 'need-admin')
  ok(await s.unlock())
  const look = ok(await s.work.removeLook(s.id, [s.at('doomed'), s.at('one')], true))
  assert.equal(look.admin, true)
  assert.equal(ok(await s.work.removeCount(s.id, look.ticket)).files, 17)
  s.shut()
  const removed = ok(await s.work.remove(s.id, look.ticket))
  assert.deepEqual([removed.failed, readdirSync(s.vault)], [[], []])
  assert.equal(readFileSync(join(s.box, 'keep', 'precious'), 'utf8'), 'p')
})

test('삭제: 일부가 권한 때문에 남으면 다시 지울 때 관리자 길로', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('mixed', 'a', 'b'), { recursive: true })
  writeFileSync(s.at('mixed', 'a', 'b', 'held'), 'x')
  // 쓸 수 있다고 보이지만 지우는 순간에 잠긴 것처럼: 보고 난 뒤에 잠근다
  const first = ok(await s.work.removeLook(s.id, [s.at('mixed')]))
  assert.equal(first.admin, undefined)
  s.shut(s.at('mixed', 'a', 'b'))
  assert.equal(ok(await s.work.remove(s.id, first.ticket)).failed[0]?.message, '권한이 없어서 일부만 지웠어요')
  assert.equal(code(await s.work.removeLook(s.id, [s.at('mixed')])), 'need-admin')
  ok(await s.unlock())
  const again = ok(await s.work.removeLook(s.id, [s.at('mixed')], true))
  assert.deepEqual(ok(await s.work.remove(s.id, again.ticket)).failed, [])
  assert.deepEqual(readdirSync(s.vault), [])
})

test('관리자 권한으로는 지우지 않는 곳이 더 많다', { skip }, async (t) => {
  const s = await practice(t)
  ok(await s.unlock())
  // 세는 데까지만 간다. 지우는 것은 부르지 않는다
  for (const path of ['/etc/ssh', '/etc/passwd', '/private/etc/sudoers', '/usr/bin', '/bin/ls']) {
    const result = await s.work.removeLook(s.id, [path], true)
    assert.deepEqual([code(result), !result.ok && /다시 들어갈 수 없게/.test(result.message)], ['protected', true], path)
  }
})

test('관리자 복사를 취소하면 cp가 멈추고 치워진다', { skip }, async (t) => {
  const s = await practice(t)
  const big = join(s.box, 'big')
  mkdirSync(big)
  for (let i = 0; i < 20_000; i++) writeFileSync(join(big, `f${i}`), '')
  ok(await s.unlock())
  const running = s.work.paste(s.id, big, s.vault, 'new', true)
  for (let i = 0; i < 1000 && !readdirSync(s.vault).length; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  s.work.pasteCancel(s.id)
  assert.equal(code(await running), 'cancelled')
  assert.deepEqual([readdirSync(s.vault), s.work.copies()], [[], 0])
})

test('링크를 거친 폴더: 진짜 경로로 하고 돌려주는 것은 보던 경로. 진짜 폴더를 남이 바꿀 수 있으면 거절', { skip }, async (t) => {
  const s = await practice(t)
  const link = join(s.box, 'link')
  symlinkSync(s.vault, link)
  writeFileSync(s.at('conf'), 'a')
  writeFileSync(join(s.box, 'mine'), 'm')
  mkdirSync(join(s.box, 'open', 'inner'), { recursive: true })
  chmodSync(join(s.box, 'open'), 0o777)
  symlinkSync(join(s.box, 'open', 'inner'), join(s.box, 'to-open'))
  ok(await s.unlock())
  assert.equal(ok(await s.work.create(s.id, link, 'new', 'file', true)), join(link, 'new'))
  assert.equal(ok(await s.work.rename(s.id, join(link, 'conf'), 'other', true)).to, join(link, 'other'))
  assert.equal(ok(await s.work.paste(s.id, join(s.box, 'mine'), link, 'new', true)), join(link, 'mine'))
  assert.equal(ok(await s.work.paste(s.id, join(s.box, 'mine'), link, 'overwrite', true)), join(link, 'mine'))
  // 진짜 경로를 이을 때 //가 생기면 /proc이 있는 서버에서 덮어쓰기가 늘 실패한다
  assert.ok(s.logged.every((entry) => !entry.command.includes(`${s.vault}//`)))
  assert.ok(s.logged.some((entry) => entry.command.includes(`to='${realpathSync(s.vault)}/mine'`)))
  const look = ok(await s.work.removeLook(s.id, [join(link, 'other')], true))
  assert.deepEqual(look.items.map((item) => item.path), [join(link, 'other')])
  assert.deepEqual(ok(await s.work.remove(s.id, look.ticket)).failed, [])
  assert.deepEqual(readdirSync(s.vault).sort(), ['mine', 'new'])
  assert.equal(code(await s.work.create(s.id, join(s.box, 'to-open'), 'x', 'file', true)), 'unsafe-folder')

  // 살펴본 뒤에 링크가 다른 곳을 가리키면 그곳에 하지 않는다
  mkdirSync(join(s.box, 'elsewhere'))
  writeFileSync(join(s.box, 'elsewhere', 'new'), '')
  const before = ok(await s.work.removeLook(s.id, [join(link, 'new')], true))
  rmSync(link)
  symlinkSync(join(s.box, 'elsewhere'), link)
  assert.equal(ok(await s.work.remove(s.id, before.ticket)).failed.length, 1)
  assert.deepEqual([existsSync(s.at('new')), existsSync(join(s.box, 'elsewhere', 'new'))], [true, true])

  // 부른 바로 뒤의 취소
  const running = s.work.paste(s.id, join(s.box, 'mine'), s.vault, 'rename', true)
  s.work.pasteCancel(s.id)
  assert.equal(code(await running), 'cancelled')
  assert.deepEqual(readdirSync(s.vault).sort(), ['mine', 'new'])
})

test('여럿을 살펴볼 때 진짜 경로는 폴더마다 한 번만 묻는다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('a'))
  mkdirSync(s.at('b'))
  const paths = ['a', 'b'].flatMap((folder) => Array.from({ length: 30 }, (_, i) => (writeFileSync(s.at(folder, `f${i}`), 'xy'), s.at(folder, `f${i}`))))
  ok(await s.unlock())
  const asked = (): number => s.logged.filter((entry) => entry.label.includes('할 폴더 확인')).length
  const look = ok(await s.work.removeLook(s.id, paths, true))
  assert.deepEqual([look.items.length, asked()], [60, 2])
  const counted = ok(await s.work.removeCount(s.id, look.ticket))
  assert.deepEqual([counted.files, counted.bytes], [60, 120])
})
