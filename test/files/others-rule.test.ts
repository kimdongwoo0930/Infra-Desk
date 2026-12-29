// "남이 쓸 수 있다"를 정하는 셸 함수를 가짜 uname·ls·getent로 갈래마다. 실제 권한은 건드리지 않는다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { guardScript, othersRule, SAVE_EXIT } from '../../src/main/commands/files/common/save'
import { fakeCommand } from '../helpers/fake-command'
import { tempDir } from '../helpers/temp'

const skip = process.platform === 'win32'
const UID = 1000
const SHELLS = ['/bin/sh', '/bin/dash'].filter((shell) => existsSync(shell))

interface World {
  os: string
  /** ls --version의 말. 없으면 busybox처럼 실패 */
  version?: string
  /** ls -lde가 찍는 것. 없으면 실패 */
  acl?: string
  passwd?: string
  group?: string
  /** 전체 목록. 없으면 한 줄짜리 답과 같다 */
  users?: string[]
  groups?: string[]
}

function rule(world: World) {
  const bin = tempDir()
  const calls = join(bin, 'calls')
  writeFileSync(calls, '')
  const say = (text: string | undefined): string => (text === undefined ? 'exit 1' : `cat <<'END'\n${text}\nEND`)
  fakeCommand(join(bin, 'uname'), say(world.os))
  fakeCommand(join(bin, 'ls'), `case $1 in\n--version) ${say(world.version)}\n;;\n-lde) ${say(world.acl)}\n;;\n*) exit 2 ;;\nesac`)
  const list = (all: string[] | undefined, one: string | undefined): string => say(all ? all.join('\n') : one)
  fakeCommand(join(bin, 'getent'), `echo "$1 $2" >> '${calls}'\ncase "$1 $2" in\n'passwd ') ${list(world.users, world.passwd)}\n;;\npasswd*) ${say(world.passwd)}\n;;\n'group ') ${list(world.groups, world.group)}\n;;\ngroup*) ${say(world.group)}\n;;\nesac`)
  /** 0이면 남이 쓸 수 있다 */
  const open = (mode: string, gid = UID, times = 1): boolean => {
    const answers = SHELLS.map((shell) => {
      const script = ['set -f', ...othersRule(UID), ...Array.from({ length: times }, () => 'open_to_others "$1" "$2" /x; echo $?')].join('\n')
      const ran = spawnSync(shell, ['-c', script, 'sh', mode, String(gid)], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' })
      assert.equal(ran.stderr, '', shell)
      return ran.stdout.trim().split('\n')
    })
    for (const answer of answers) assert.deepEqual(answer, answers[0])
    assert.equal(new Set(answers[0]).size, 1)
    return answers[0]![0] === '0'
  }
  return { open, calls: (): string[] => readFileSync(calls, 'utf8').split('\n').filter(Boolean) }
}

const coreutils = 'ls (GNU coreutils) 9.4'
const me = { passwd: `ubuntu:x:${UID}:${UID}:Ubuntu,,,:/home/ubuntu:/bin/bash`, group: `ubuntu:x:${UID}:` }
const linux = (more: Partial<World> = {}): World => ({ os: 'Linux', version: coreutils, ...me, ...more })

test('리눅스: others 쓰기는 남이 쓰고, 그룹 쓰기가 없으면 아니다', { skip }, () => {
  const { open, calls } = rule(linux({ group: `other:x:${UID}:bob` }))
  assert.equal(open('drwxr-xrwx'), true)
  assert.equal(open('drwxr-xr-x'), false)
  assert.equal(open('drwxr-xr-x+'), false)
  assert.deepEqual(calls(), [])
})

test('리눅스: 나 혼자 쓰는 그룹의 그룹 쓰기는 괜찮다. 같은 gid는 한 번만 묻는다', { skip }, () => {
  const { open, calls } = rule(linux())
  assert.equal(open('drwxrwxr-x', UID, 3), false)
  assert.deepEqual(calls().slice(0, 4), ['passwd 1000', 'group 1000', 'passwd ', 'group '])
  assert.equal(calls().length, 4 * SHELLS.length)
  assert.equal(rule(linux({ group: `ubuntu:x:${UID}:ubuntu` })).open('drwxrwxr-x'), false)
})

test('리눅스: ACL(+), +를 안 찍는 ls, 남이 든 그룹, 다른 그룹, getent가 없는 곳은 남이 쓴다', { skip }, () => {
  assert.equal(rule(linux()).open('drwxrwxr-x+'), true)
  assert.equal(rule(linux({ version: undefined })).open('drwxrwxr-x'), true)
  assert.equal(rule(linux({ group: `ubuntu:x:${UID}:ubuntu,bob` })).open('drwxrwxr-x'), true)
  assert.equal(rule(linux({ group: `deploy:x:${UID}:` })).open('drwxrwxr-x'), true)
  assert.equal(rule(linux({ passwd: `ubuntu:x:${UID}:2000::/home/ubuntu:/bin/sh` })).open('drwxrwxr-x'), true)
  assert.equal(rule(linux({ group: undefined })).open('drwxrwxr-x'), true)
  assert.equal(rule(linux({ passwd: undefined })).open('drwxrwxr-x'), true)
})

test('리눅스: 기본 그룹이 내 그룹인 다른 계정이나, gid가 같은 다른 이름의 그룹이 있으면 남이 쓴다', { skip }, () => {
  const root = 'root:x:0:0::/root:/bin/sh'
  const open = (more: Partial<World>): boolean => rule(linux(more)).open('drwxrwxr-x')
  assert.equal(open({ users: [root, me.passwd] }), false)
  assert.equal(open({ users: [root, me.passwd, `alice:x:1001:${UID}::/home/alice:/bin/sh`] }), true)
  // uid가 같은 다른 이름은 나다
  assert.equal(open({ users: [me.passwd, `toor:x:${UID}:${UID}::/:/bin/sh`] }), false)
  assert.equal(open({ groups: [me.group, `twin:x:${UID}:`] }), true)
  // 같은 이름과 gid가 두 줄이면(파일과 LDAP) 모든 줄의 구성원을 본다
  assert.equal(open({ groups: [me.group, `ubuntu:x:${UID}:ubuntu`] }), false)
  assert.equal(open({ groups: [me.group, `ubuntu:x:${UID}:bob`] }), true)
  // 다 받지 못한 목록
  assert.equal(open({ users: [''] }), true)
  assert.equal(open({ users: [root] }), true)
  assert.equal(open({ groups: [''] }), true)
  assert.equal(open({ groups: ['root:x:0:'] }), true)
})

test('권한 글자를 못 읽었으면 남이 쓴다', { skip }, () => {
  for (const os of ['Linux', 'Darwin', 'FreeBSD']) {
    const { open } = rule({ os, version: coreutils, acl: 'x', ...me })
    assert.deepEqual([open(''), open('drwx')], [true, true], os)
  }
})

test('리눅스: 그룹 0은 구성원이 없거나 root와 나뿐일 때만', { skip }, () => {
  const zero = (members: string): boolean => rule(linux({ group: `root:x:0:${members}` })).open('drwxrwxr-x', 0)
  assert.deepEqual([zero(''), zero('root,ubuntu'), zero('bob'), zero('ubuntu,bob')], [false, false, true, true])
  // 전체 목록은 보지 않는다(RHEL의 operator처럼 기본 그룹이 0인 계정)
  const rhel = rule(linux({ group: 'root:x:0:', users: [me.passwd, 'operator:x:11:0::/root:/sbin/nologin'] }))
  assert.equal(rhel.open('drwxrwxr-x', 0), false)
  assert.ok(!rhel.calls().includes('passwd '))
})

test('맥: 그룹 쓰기는 0과 80만. ACL의 allow에 쓰는 권한이 있으면 남이 쓴다', { skip }, () => {
  const mac = (acl: string | undefined, mode = 'drwxr-xr-x@', gid = 0): boolean => rule({ os: 'Darwin', acl }).open(mode, gid)
  const head = 'drwxr-xr-x+ 2 501 20 64 Jan  1 00:00 /x'
  assert.equal(mac(head, 'drwxrwxr-x', 0), false)
  assert.equal(mac(head, 'drwxrwxr-x', 80), false)
  assert.equal(mac(head, 'drwxrwxr-x', 20), true)
  assert.equal(mac(`${head}\n 0: group:everyone deny delete`), false)
  assert.equal(mac(`${head}\n 0: user:bob allow list,search,writeattr,writeextattr,readsecurity`), false)
  assert.equal(mac(`${head}\n 0: user:bob allow list,add_file,search`), true)
  assert.equal(mac(`${head}\n 0: group:staff inherited allow delete_child`), true)
  assert.equal(mac(`${head}\n 0: user:bob allow chown`), true)
  assert.equal(mac(undefined), true)
})

test('그 밖(BSD): 그룹 쓰기는 0만, +가 있으면 남이 쓴다', { skip }, () => {
  const { open } = rule({ os: 'FreeBSD' })
  assert.deepEqual([open('drwxrwxr-x', 0), open('drwxrwxr-x', 80), open('drwxr-xr-x+', 0), open('drwxr-xr-x', 80)], [false, true, true, false])
})

test('맥의 진짜 ls -lde: 임시 폴더에 건 ACL을 읽는다', { skip: process.platform !== 'darwin' }, () => {
  const folder = tempDir()
  const open = (): string => spawnSync('/bin/sh', ['-c', ['set -f', ...othersRule(UID), 'open_to_others drwx------ 20 "$1"; echo $?', 'open_to_others drwx------ 20 "$1" || :', 'mac_acl_write "$1"; echo $?'].join('\n'), 'sh', folder], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).stdout.trim().split('\n').at(-1)!
  const acl = (...args: string[]): void => void assert.equal(spawnSync('/bin/chmod', [...args, folder]).status, 0)
  assert.equal(open(), '1')
  acl('+a', 'user:nobody deny delete')
  acl('+a', 'user:nobody allow list,search,readattr')
  assert.equal(open(), '1')
  acl('+a', 'user:nobody allow add_file')
  assert.equal(open(), '0')
  acl('-N')
})

test('맥의 진짜 ACL: 남에게 쓰기를 준 sticky 폴더 아래는 root가 쓰지 않는다', { skip: process.platform !== 'darwin' }, () => {
  const sticky = join(realpathSync(tempDir()), 'sticky')
  mkdirSync(join(sticky, 'mine'), { recursive: true })
  chmodSync(sticky, 0o1777)
  const marks = { start: 'start-mark', done: 'done-mark' }
  const exit = (): number | null => spawnSync('/bin/sh', ['-c', guardScript(join(sticky, 'mine', 'file'), marks, { uid: process.getuid!() }).script], { env: { PATH: '/usr/bin:/bin' } }).status
  assert.equal(exit(), 0)
  assert.equal(spawnSync('/bin/chmod', ['+a', 'user:nobody allow add_file,delete_child', sticky]).status, 0)
  assert.equal(exit(), SAVE_EXIT.unsafeFolder)
  assert.equal(spawnSync('/bin/chmod', ['-N', sticky]).status, 0)
})
