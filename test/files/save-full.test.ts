// 디스크가 꽉 찼거나 쓰다가 끊겨도 원래 내용이 남는다. 진짜 셸로 저장 스크립트를 돌린다
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { overwriteScript, SAVE_EXIT } from '../../src/main/commands/files/common/save'
import { scriptLine } from '../../src/main/commands/run'
import { cksum } from '../../src/main/ssh/files/cksum'
import { removeDir, tempDir } from '../helpers/temp'

const OLD = 'old line\n'.repeat(300)
const NEW = 'new content\n'.repeat(5000)
const MARKS = { start: 'mark-start', done: 'mark-done' }

function files(target: string, spare: string) {
  const paths = { target, temp: join(spare, 'infradesk-new'), backup: join(spare, 'infradesk-old') }
  writeFileSync(paths.target, OLD)
  writeFileSync(paths.temp, NEW)
  return paths
}
/** 사본의 빈 자리는 앱이 SFTP로 먼저 만든다 */
const save = (paths: { target: string; temp: string; backup: string }, path = '/usr/bin:/bin', reserve = true) =>
  (reserve && writeFileSync(paths.backup, ''), spawnSync('/bin/sh', ['-c', scriptLine(overwriteScript({ ...paths, expected: cksum(Buffer.from(OLD)), next: cksum(Buffer.from(NEW)) }, MARKS).script)], { encoding: 'utf8', env: { PATH: path } }))
const read = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)

/** 2MB 디스크 이미지를 붙이고, fill()을 부르면 남은 자리를 다 채운다 */
function smallDisk(t: TestContext) {
  // tempDir의 지우기는 t.after보다 먼저 돌아서, 붙인 것을 떼고 지우는 차례를 여기서 정한다
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'infradesk-test-')))
  const volume = join(root, 'volume')
  mkdirSync(volume)
  execFileSync('hdiutil', ['create', '-quiet', '-size', '2m', '-fs', 'HFS+', '-volname', 'infradesk-test', join(root, 'disk.dmg')])
  execFileSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', volume, join(root, 'disk.dmg')])
  t.after(() => {
    execFileSync('hdiutil', ['detach', '-quiet', '-force', volume])
    removeDir(root)
  })
  return { root, volume, fill: () => void spawnSync('/bin/sh', ['-c', 'dd if=/dev/zero of="$1/filler" bs=64k; dd if=/dev/zero of="$1/filler2" bs=512', 'sh', volume], { stdio: 'ignore' }) }
}

const mac = process.platform === 'darwin'

test('원래 파일의 디스크만 꽉 차면 되돌리고 임시 파일 둘을 지운다', { skip: !mac }, (t) => {
  const disk = smallDisk(t)
  const paths = files(join(disk.volume, 'app.conf'), disk.root)
  disk.fill()
  const ran = save(paths)
  assert.equal(ran.status, SAVE_EXIT.restored, ran.stderr)
  assert.deepEqual([read(paths.target), read(paths.temp), read(paths.backup)], [OLD, undefined, undefined])
  assert.equal(ran.stdout, 'mark-start\n')
})

test('사본을 둘 곳까지 꽉 차면 원래 파일에 손대지 않는다', { skip: !mac }, (t) => {
  const disk = smallDisk(t)
  const paths = files(join(disk.volume, 'app.conf'), disk.volume)
  writeFileSync(paths.backup, '')
  disk.fill()
  const ran = save(paths, undefined, false)
  assert.equal(ran.status, SAVE_EXIT.noBackup, ran.stderr)
  assert.deepEqual([read(paths.target), read(paths.temp), read(paths.backup)], [OLD, NEW, undefined])
})

/** 첫 cat은 사본, 둘째는 새 내용(일부만 쓰고 실패), 셋째는 되돌리기인 셸. third가 셋째의 일 */
function breaking(third: string): { paths: ReturnType<typeof files>; path: string } {
  const root = tempDir()
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'cat'), `#!/bin/sh\nn=$(($(/bin/cat '${root}/count' 2>/dev/null || echo 0) + 1))\necho $n > '${root}/count'\ncase $n in\n1) exec /bin/cat;;\n2) /usr/bin/head -c 20; exit 1;;\n*) ${third};;\nesac\n`)
  chmodSync(join(bin, 'cat'), 0o755)
  return { paths: files(join(root, 'app.conf'), root), path: `${bin}:/usr/bin:/bin` }
}

test('되돌리지도 못하면 그렇게 끝나고 임시 파일 둘이 남는다', { skip: process.platform === 'win32' }, () => {
  const { paths, path } = breaking('/usr/bin/head -c 10; exit 1')
  const ran = save(paths, path)
  assert.equal(ran.status, SAVE_EXIT.broken, ran.stderr)
  assert.deepEqual([read(paths.temp), read(paths.backup)], [NEW, OLD])
  assert.notEqual(read(paths.target), OLD)
})

test('되돌리는 도중에 끊겨도 원래 내용의 사본과 새 내용이 남는다', { skip: process.platform === 'win32' }, () => {
  const { paths, path } = breaking('/usr/bin/head -c 10; kill -9 $PPID')
  const ran = save(paths, path)
  assert.ok(ran.status !== 0 && !ran.stdout.includes(MARKS.done), `${ran.status} ${ran.stdout}`)
  assert.deepEqual([read(paths.temp), read(paths.backup)], [NEW, OLD])
})
