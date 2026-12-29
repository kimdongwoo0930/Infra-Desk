// 파일 작업: 복사. 임시 폴더(상자) 밖에 쓰지 못하는 sshd에서만 돈다(boxed-sshd.ts)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { code, ok } from '../helpers/files'
import { practice } from '../helpers/work'
import { fakeCommand } from '../helpers/fake-command'

const skip = skipBoxed

test('복사: 링크는 링크로, 권한과 시각은 그대로. 같은 곳에는 새 이름으로', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('src'))
  mkdirSync(s.at('dest'))
  s.write('src/secret', 's')
  chmodSync(s.at('src', 'secret'), 0o600)
  symlinkSync('secret', s.at('src', 'link'))
  const [look] = ok(await s.work.pasteLook(s.id, [s.at('src')], s.at('dest')))
  assert.deepEqual([look!.name, look!.from.kind, look!.to, look!.same], ['src', 'dir', undefined, false])
  assert.equal(ok(await s.work.paste(s.id, s.at('src'), s.at('dest'), 'new')), s.at('dest', 'src'))
  assert.equal(statSync(s.at('dest', 'src', 'secret')).mode & 0o777, 0o600)
  assert.equal(readlinkSync(s.at('dest', 'src', 'link')), 'secret')
  assert.equal(Math.floor(statSync(s.at('dest', 'src', 'secret')).mtimeMs / 1000), Math.floor(statSync(s.at('src', 'secret')).mtimeMs / 1000))
  assert.equal(s.work.failed().copy.count, 0)
  assert.equal(code(await s.work.paste(s.id, s.at('src'), s.at('dest'), 'new')), 'exists')
  assert.deepEqual([s.work.failed().copy.count, s.work.failed().copy.serverId], [1, s.id])
  assert.equal(ok(await s.work.paste(s.id, s.at('src'), s.dir, 'rename')), s.at('src (1)'))
  assert.equal(ok(await s.work.paste(s.id, s.at('src', 'link'), s.dir, 'new')), s.at('link'))
  assert.ok(lstatSync(s.at('link')).isSymbolicLink())
  assert.ok(!readdirSync(s.dir).some((name) => name.startsWith('.infradesk')))
})

test('폴더를 자기 안에 붙이지 않는다. 링크를 거친 자기 안도', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('a', 'b'), { recursive: true })
  symlinkSync(s.at('a', 'b'), s.at('to-b'))
  for (const folder of [s.at('a'), s.at('a', 'b'), s.at('to-b')]) {
    assert.equal(code(await s.work.paste(s.id, s.at('a'), folder, 'rename')), 'same-file', folder)
    assert.equal(code(await s.work.pasteLook(s.id, [s.at('a')], folder)), 'same-file', folder)
  }
  assert.deepEqual(readdirSync(s.at('a', 'b')), [])
})

test('덮어쓰기는 파일 위에 파일만. 있던 파일의 inode와 권한이 남는다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('dest'))
  mkdirSync(s.at('dir'))
  mkdirSync(s.at('dest', 'dir'))
  s.write('conf', 'new\n')
  s.write('dest/conf', 'old\n')
  chmodSync(s.at('dest', 'conf'), 0o640)
  const inode = statSync(s.at('dest', 'conf')).ino
  assert.equal(ok(await s.work.paste(s.id, s.at('conf'), s.at('dest'), 'overwrite')), s.at('dest', 'conf'))
  const after = statSync(s.at('dest', 'conf'))
  assert.deepEqual([readFileSync(s.at('dest', 'conf'), 'utf8'), after.ino, after.mode & 0o777], ['new\n', inode, 0o640])
  assert.deepEqual(readdirSync(s.at('dest')).sort(), ['conf', 'dir'])
  assert.equal(code(await s.work.paste(s.id, s.at('dir'), s.at('dest'), 'overwrite')), 'folder-over')
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.dir, 'overwrite')), 'same-file')
  // 링크를 거친 같은 파일
  symlinkSync(s.dir, s.at('self'))
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.at('self'), 'overwrite')), 'same-file')
  execFileSync('ln', [s.at('conf'), s.at('dir', 'conf')])
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.at('dir'), 'overwrite')), 'same-file')
  assert.equal(readFileSync(s.at('conf'), 'utf8'), 'new\n')
})

/** 반쯤 만들고 멈춰 있는 cp. 누구인지 적어 둔다 */
async function slowCopy(t: TestContext) {
  const s = await practice(t, { bin: true })
  mkdirSync(join(s.box, 'bin'))
  const pid = join(s.box, 'cp.pid')
  fakeCommand(join(s.box, 'bin', 'cp'), `for last; do :; done\nmkdir "$last"; echo part > "$last/part"\necho $$ > '${pid}'\nexec sleep 60\n`)
  mkdirSync(s.at('big'))
  mkdirSync(s.at('dest'))
  const running = s.work.paste(s.id, s.at('big'), s.at('dest'), 'new')
  for (let i = 0; i < 500 && !existsSync(pid); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const child = Number(readFileSync(pid, 'utf8'))
  const alive = (): boolean => {
    try {
      return process.kill(child, 0)
    } catch {
      return false
    }
  }
  const cleaned = async (): Promise<void> => {
    for (let i = 0; i < 300 && (alive() || readdirSync(s.at('dest')).length); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual([alive(), readdirSync(s.at('dest'))], [false, []])
  }
  return { ...s, running, cleaned }
}

test('복사를 취소하면 서버의 cp가 멈추고 임시 이름이 지워진다', { skip }, async (t) => {
  const s = await slowCopy(t)
  assert.equal(s.work.copies(), 1)
  s.work.pasteCancel(s.id)
  assert.equal(code(await s.running), 'cancelled')
  assert.equal(s.work.copies(), 0)
  // 사용자가 그만둔 것은 못 끝낸 것이 아니다
  assert.equal(s.work.failed().copy.count, 0)
  await s.cleaned()
})

test('입력을 닫아도 cp가 끝나지 않으면 기다리다 스스로 끝내고, 남았을 수 있다고 말한다', { skip }, async (t) => {
  const s = await practice(t, { bin: true }, { stopMs: 300 })
  mkdirSync(join(s.box, 'bin'))
  const pid = join(s.box, 'cp.pid')
  // TERM을 무시하는 cp
  fakeCommand(join(s.box, 'bin', 'cp'), `trap '' TERM\necho $$ > '${pid}'\nexec sleep 30\n`)
  mkdirSync(s.at('big'))
  mkdirSync(s.at('dest'))
  const running = s.work.paste(s.id, s.at('big'), s.at('dest'), 'new')
  for (let i = 0; i < 500 && !(existsSync(pid) && readFileSync(pid, 'utf8').endsWith('\n')); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const child = Number(readFileSync(pid, 'utf8'))
  try {
    const began = Date.now()
    s.work.pasteCancel(s.id)
    const result = await running
    assert.deepEqual([code(result), !result.ok && /남았을 수 있어요/.test(result.message), s.work.copies()], ['unknown', true, 0])
    assert.ok(Date.now() - began < 3000)
  } finally {
    process.kill(child, 'SIGKILL')
  }
})

test('복사 중에 연결이 끊겨도 cp가 멈추고 치워진다', { skip }, async (t) => {
  const s = await slowCopy(t)
  s.files.closeAll()
  assert.equal(code(await s.running), 'disconnected')
  await s.cleaned()
})

test('부른 바로 뒤에 누른 취소도 듣는다. 끄기 전에 묻는 수도 처음부터 센다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('big'))
  for (let i = 0; i < 400; i++) s.write(`big/${i}`)
  mkdirSync(s.at('dest'))
  s.write('new', 'new\n')
  s.write('dest/new', 'old\n')
  // 채널이 열리는 동안과 그 앞
  for (const wait of [undefined, 0, 5, 20, 40]) {
    for (const [source, mode] of [['big', 'new'], ['new', 'overwrite']] as const) {
      const running = s.work.paste(s.id, s.at(source), s.at('dest'), mode)
      assert.equal(s.work.copies(), 1)
      if (wait !== undefined) await new Promise((resolve) => setTimeout(resolve, wait))
      s.work.pasteCancel(s.id)
      const result = await running
      // 늦게 누른 것은 이미 끝났을 수 있다. 부른 바로 뒤의 것은 반드시 멈춘다
      if (wait === undefined) assert.equal(code(result), 'cancelled', mode)
      if (result.ok) {
        rmSync(s.at('dest', 'big'), { recursive: true, force: true })
        s.write('dest/new', 'old\n')
        continue
      }
      assert.equal(code(result), 'cancelled')
      assert.deepEqual([readdirSync(s.at('dest')), readFileSync(s.at('dest', 'new'), 'utf8')], [['new'], 'old\n'], `${mode} ${wait}`)
      assert.equal(s.work.copies(), 0)
    }
  }
})

test('덮어쓰기는 원래 파일에 쓰기 전에는 멈춘다', { skip }, async (t) => {
  const s = await practice(t, { bin: true })
  mkdirSync(join(s.box, 'bin'))
  const seen = join(s.box, 'summing')
  // cksum에서 잠깐 선다: 베낀 뒤, 덮어쓰기 앞
  fakeCommand(join(s.box, 'bin', 'cksum'), `: > '${seen}'\nsleep 1\nexec /usr/bin/cksum "$@"\n`)
  s.write('new', 'new\n')
  mkdirSync(s.at('dest'))
  s.write('dest/new', 'old\n')
  const running = s.work.paste(s.id, s.at('new'), s.at('dest'), 'overwrite')
  for (let i = 0; i < 500 && !existsSync(seen); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  s.work.pasteCancel(s.id)
  assert.equal(code(await running), 'cancelled')
  assert.deepEqual([readdirSync(s.at('dest')), readFileSync(s.at('dest', 'new'), 'utf8')], [['new'], 'old\n'])
})

test('글자가 다른 이름으로 가리켜도 폴더를 자기 안에 붙여넣지 않는다', { skip: skip || process.platform !== 'darwin' }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('d', 'inner'), { recursive: true })
  const alias = `/System/Volumes/Data${realpathSync(s.at('d', 'inner'))}`
  assert.equal(code(await s.work.paste(s.id, s.at('d'), alias, 'new')), 'same-file')
  assert.deepEqual(readdirSync(s.at('d', 'inner')), [])
})

// 덮어쓰기의 글은 /proc이 있는 곳에서 연 파일의 경로를 글자로 견준다
test('링크를 거친 폴더의 덮어쓰기는 푼 경로로 쓴다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('real'))
  symlinkSync(s.at('real'), s.at('link'))
  s.write('conf', 'new\n')
  s.write('real/conf', 'old\n')
  assert.equal(ok(await s.work.paste(s.id, s.at('conf'), s.at('link'), 'overwrite')), s.at('link', 'conf'))
  assert.equal(readFileSync(s.at('real', 'conf'), 'utf8'), 'new\n')
  assert.ok(s.logged.some((entry) => entry.command.includes(`to='${realpathSync(s.at('real', 'conf'))}'`)))
})

// 디스크를 연결해 보는 시험이라 손으로 돌릴 때만. 상자(TMPDIR 아래) 안에 exFAT과 FAT 이미지를 연결한다:
// TMPDIR=/private/tmp/어디 INFRADESK_DISK_TEST=1 node --import ./test/helpers/register.mjs --test test/files/work-copy.test.ts
test('권한을 저장하지 않는 디스크에도 파일과 폴더를 복사하고 덮어쓴다', { skip: skip || process.platform !== 'darwin' || !process.env.INFRADESK_DISK_TEST }, async (t) => {
  const s = await practice(t)
  s.write('new', 'new\n')
  mkdirSync(s.at('folder', 'inner'), { recursive: true })
  s.write('folder/inner/a', 'a\n')
  for (const format of ['ExFAT', 'MS-DOS']) {
    const image = join(s.box, `${format}.dmg`)
    const disk = s.at(format)
    mkdirSync(disk)
    execFileSync('hdiutil', ['create', '-quiet', '-size', '8m', '-fs', format, '-volname', 'IDR61', image])
    execFileSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', disk, image])
    try {
      // 권한이 700이 되지 않는 디스크인지
      mkdirSync(join(disk, 'probe'), { mode: 0o700 })
      t.diagnostic(`${format}: ${execFileSync('ls', ['-ld', join(disk, 'probe')]).toString().trim()}`)
      rmSync(join(disk, 'probe'), { recursive: true })
      ok(await s.work.paste(s.id, s.at('new'), disk, 'new'))
      ok(await s.work.paste(s.id, s.at('folder'), disk, 'new'))
      writeFileSync(join(disk, 'new'), 'old\n')
      ok(await s.work.paste(s.id, s.at('new'), disk, 'overwrite'))
      assert.deepEqual([readFileSync(join(disk, 'new'), 'utf8'), readFileSync(join(disk, 'folder', 'inner', 'a'), 'utf8')], ['new\n', 'a\n'])
      // 만들기, 이름 바꾸기, 편집기의 저장(있던 파일, 그사이 지워진 파일)
      ok(await s.work.create(s.id, disk, 'made', 'file'))
      ok(await s.work.rename(s.id, join(disk, 'made'), 'renamed'))
      ok(await s.work.rename(s.id, join(disk, 'renamed'), 'Renamed'))
      assert.equal(code(await s.work.rename(s.id, join(disk, 'Renamed'), 'new')), 'exists')
      const file = ok(await s.files.read(s.id, join(disk, 'new')))
      assert.equal(ok(await s.files.save(s.id, join(disk, 'new'), file.ticket, 'saved\n')).kind, 'saved')
      assert.equal(readFileSync(join(disk, 'new'), 'utf8'), 'saved\n')
      assert.deepEqual(readdirSync(disk).filter((name) => name.startsWith('.infradesk-')), [])
    } finally {
      execFileSync('hdiutil', ['detach', '-quiet', '-force', disk])
    }
  }
})

test('적은 새 이름으로 붙인다. 있는 이름이면 번호를 붙이지 않고 실패한다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('dest'))
  s.write('a', 'new')
  s.write('dest/taken', 'old')
  assert.equal(ok(await s.work.paste(s.id, s.at('a'), s.at('dest'), 'rename', false, 'fresh')), s.at('dest', 'fresh'))
  assert.equal(code(await s.work.paste(s.id, s.at('a'), s.at('dest'), 'rename', false, 'taken')), 'exists')
  for (const name of ['../x', 'a/b', '..', '']) assert.equal(code(await s.work.paste(s.id, s.at('a'), s.at('dest'), 'rename', false, name)), 'invalid-name', name)
  assert.equal(readFileSync(s.at('dest', 'taken'), 'utf8'), 'old')
  assert.deepEqual(readdirSync(s.at('dest')).sort(), ['fresh', 'taken'])
})

test('여러 개를 나란히 살펴봐도 답은 고른 차례이고, 까닭은 가장 앞에서 실패한 것의 것이다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('to'))
  const names = Array.from({ length: 30 }, (_, i) => `f${i}`)
  const paths = names.map((name) => s.write(name))
  assert.deepEqual(ok(await s.work.pasteLook(s.id, paths, s.at('to'))).map((look) => look.name), names)
  // 뒤의 것(자기 안으로)보다 앞의 것(없는 것)의 까닭
  const mixed = [...paths.slice(0, 9), s.at('none'), s.at('to'), ...paths.slice(9)]
  assert.equal(code(await s.work.pasteLook(s.id, mixed, s.at('to'))), 'not-found')
  const itself = await s.work.pasteLook(s.id, [paths[0]!, s.at('to'), s.at('none')], s.at('to'))
  assert.equal(!itself.ok && itself.message, '폴더를 자기 안에는 붙여넣을 수 없어요')
})
