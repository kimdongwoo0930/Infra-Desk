// 진짜 sudo로. GitHub 러너에서만 돈다(sudo-distro.yml). 서버는 러너에 띄운 컨테이너거나 맥 러너 자신이다.
// 앱의 코드가 보내는 sudo는 서버에서 불린다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { code, ok } from '../helpers/files'
import { account, CONTAINER, EXPECT_SUDO_RS, linux, put, quote, root, skip, SUDO_PASSWORD } from './at'

const SECRET = linux ? '/srv/secret' : '/private/var/idr-secret'
const RACE = linux ? '/srv/race' : '/private/var/idr-race'
const VICTIM = linux ? '/etc/idr-victim' : '/private/var/idr-victim'

const sha = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex')
const shaOf = (path: string): string => root(`cat ${quote(path)} | ${linux ? 'sha256sum' : 'shasum -a 256'}`).slice(0, 64)
const owner = (path: string): string => root(linux ? `stat -c '%u %a' ${quote(path)}` : `stat -f '%u %Lp' ${quote(path)}`).trim()

/** 1MB. NUL만 빼고 터미널이 바꿀 만한 글자를 모두 섞는다(pty가 끼면 \n, \r, ^C, ^D가 달라진다) */
function mixed(): string {
  const chars = [...Array.from({ length: 127 }, (_, i) => String.fromCharCode(i + 1)), '가', '힣', '€']
  return Array.from(randomBytes(700_000), (byte) => chars[byte % chars.length]).join('')
}

test('비밀번호가 있는 계정: 폴더를 보고, 1MB가 그대로 오고, 저장한 뒤 소유자와 권한이 그대로다', { skip }, async (t) => {
  if (EXPECT_SUDO_RS) assert.match(root('sudo --version'), /sudo-rs/i)
  const body = mixed()
  put(`${SECRET}/big`, body)
  root(`chmod 640 ${SECRET}/big`)
  const s = await account(t, 'idadmin')
  assert.equal(code(await s.files.list(s.id, SECRET)), 'need-admin')
  assert.equal(ok(await s.files.sudoAsks(s.id)).password, true)
  assert.equal(code(await s.files.unlock(s.id, `${SUDO_PASSWORD}x`)), 'wrong-password')
  assert.equal(s.files.remembersAdmin(s.id), false)
  ok(await s.files.unlock(s.id, SUDO_PASSWORD))
  assert.equal(s.files.remembersAdmin(s.id), true)
  assert.equal(ok(await s.files.list(s.id, SECRET)).admin, true)
  const file = ok(await s.files.read(s.id, `${SECRET}/big`))
  assert.ok(file.content.kind === 'whole')
  assert.equal(sha(file.content.text), sha(body))

  const next = `${body}끝\n`
  const saved = ok(await s.files.save(s.id, `${SECRET}/big`, file.ticket, next, true))
  assert.ok(saved.kind === 'saved', JSON.stringify(saved))
  assert.equal(shaOf(`${SECRET}/big`), sha(next))
  assert.equal(owner(`${SECRET}/big`), '0 640')

  // 없어진 파일은 root의 것으로 다시 만든다
  root(`rm ${SECRET}/big`)
  const gone = ok(await s.files.save(s.id, `${SECRET}/big`, saved.ticket, 'again\n', true))
  assert.ok(gone.kind === 'gone', JSON.stringify(gone))
  assert.equal(ok(await s.files.save(s.id, `${SECRET}/big`, gone.ticket, 'again\n', true)).kind, 'saved')
  assert.equal(owner(`${SECRET}/big`), '0 640')
  assert.ok(!JSON.stringify(s.logged).includes(SUDO_PASSWORD))
})

test('NOPASSWD 계정은 묻지 않고 열고 저장한다', { skip }, async (t) => {
  put(`${SECRET}/conf`, 'a\n')
  const s = await account(t, 'idnopass')
  assert.equal(ok(await s.files.list(s.id, SECRET)).admin, true)
  const file = ok(await s.files.read(s.id, `${SECRET}/conf`))
  assert.equal(ok(await s.files.save(s.id, `${SECRET}/conf`, file.ticket, 'b\n', true)).kind, 'saved')
  assert.equal(root(`cat ${SECRET}/conf`), 'b\n')
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('권한이 없는 계정은 틀린 것과 같은 말을 듣고 기억하지 않는다', { skip }, async (t) => {
  const s = await account(t, 'idplain')
  assert.equal(code(await s.files.list(s.id, SECRET)), 'need-admin')
  assert.equal(code(await s.files.unlock(s.id, SUDO_PASSWORD)), 'wrong-password')
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('남이 쓸 수 있는 폴더에서 0.5ms마다 링크로 바꿔도 다른 파일은 그대로다', { skip }, async (t) => {
  const conf = `${RACE}/conf`
  root(`printf 'v\\n' > ${conf}; chown idplain ${conf}; chmod 644 ${conf}; rm -f /tmp/idr-stop`)
  const s = await account(t, 'idnopass')
  let { ticket } = ok(await s.files.read(s.id, conf))
  const attack = `chdir "${RACE}"; my $n = 0; while (1) { rename "conf", "hold"; symlink "${VICTIM}", "conf"; select undef, undef, undef, 0.0005; rename "hold", "conf"; select undef, undef, undef, 0.0005; last if !(++$n % 100) && -e "/tmp/idr-stop" }`
  if (linux) execFileSync('docker', ['exec', '-d', '-u', 'idplain', CONTAINER!, 'perl', '-e', attack])
  else execFileSync('sh', ['-c', `sudo -u idplain perl -e ${quote(attack)} >/dev/null 2>&1 &`])
  const counts: Record<string, number> = {}
  try {
    for (let i = 0; i < 250; i++) {
      const result = await s.files.save(s.id, conf, ticket, `v${i}\n`, true)
      const kind = result.ok ? result.value.kind : result.code
      counts[kind] = (counts[kind] ?? 0) + 1
      if (result.ok && result.value.kind === 'saved') ticket = result.value.ticket
      assert.equal(root(`cat ${VICTIM}`), 'victim\n', `${i}번째, ${JSON.stringify(counts)}`)
    }
  } finally {
    root('touch /tmp/idr-stop')
  }
  t.diagnostic(JSON.stringify(counts))
  // 맥은 남이 바꿀 수 있는 폴더에는 관리자 권한으로 저장하지 않는다
  if (linux) assert.ok(counts['saved'], JSON.stringify(counts))
  else assert.ok(!counts['saved'] && counts['unsafe-folder'], JSON.stringify(counts))
})

test('/proc으로 쓸 때: 이름의 줄바꿈, 하드 링크', { skip: skip || !linux }, async (t) => {
  const s = await account(t, 'idnopass')
  root(`rm -rf ${SECRET}/names; mkdir ${SECRET}/names`)
  for (const name of ['a\nb', 'end\n', 'sp ace (deleted)']) {
    const path = `${SECRET}/names/${name}`
    put(path, 'old\n')
    const file = ok(await s.files.read(s.id, path))
    const result = await s.files.save(s.id, path, file.ticket, 'new\n', true)
    assert.equal(result.ok && result.value.kind, 'saved', `${JSON.stringify(name)} ${JSON.stringify(result)}`)
    assert.equal(root(`cat ${quote(path)}`), 'new\n')
  }
  put(`${SECRET}/names/one`, 'old\n')
  root(`ln ${SECRET}/names/one ${SECRET}/names/two`)
  const file = ok(await s.files.read(s.id, `${SECRET}/names/one`))
  assert.equal(ok(await s.files.save(s.id, `${SECRET}/names/one`, file.ticket, 'new\n', true)).kind, 'saved')
  assert.equal(root(`cat ${SECRET}/names/two`), 'new\n')
  assert.equal(root(`ls ${SECRET}/names | wc -l`).trim(), '7')
})

test('디스크가 꽉 차도 원래 내용이 남는다', { skip: skip || !linux }, async (t) => {
  put('/small/d/conf', 'keep\n')
  root('dd if=/dev/zero of=/small/fill bs=1024 2>/dev/null || true')
  const s = await account(t, 'idnopass')
  const file = ok(await s.files.read(s.id, '/small/d/conf'))
  const result = await s.files.save(s.id, '/small/d/conf', file.ticket, 'x'.repeat(100_000), true)
  assert.equal(code(result), 'untouched', JSON.stringify(result))
  assert.equal(root('cat /small/d/conf'), 'keep\n')
  root('rm /small/fill')
})

test('푼 뒤에 서버에서 비밀번호를 바꾸면 저장이 한 번만 틀리고 다시 묻는다', { skip: skip || !linux }, async (t) => {
  const path = `${SECRET}/changed`
  put(path, 'a\n')
  const s = await account(t, 'idadmin')
  ok(await s.files.unlock(s.id, SUDO_PASSWORD))
  const file = ok(await s.files.read(s.id, path))
  const change = (password: string): void => void root('chpasswd', Buffer.from(`idadmin:${password}\n`))
  change(`${SUDO_PASSWORD}-new`)
  try {
    assert.equal(code(await s.files.save(s.id, path, file.ticket, 'b\n', true)), 'need-admin')
    assert.equal(s.files.remembersAdmin(s.id), false)
    assert.equal(ok(await s.files.sudoAsks(s.id)).password, true)
    assert.equal(root(`cat ${path}`), 'a\n')
  } finally {
    change(SUDO_PASSWORD)
  }
  ok(await s.files.unlock(s.id, SUDO_PASSWORD))
  assert.equal(ok(await s.files.save(s.id, path, file.ticket, 'b\n', true)).kind, 'saved')
})

test('맥: 사용자의 .zshenv가 가짜 cat과 sudo를 PATH 앞에 둬도 root가 그것을 돌지 않는다', { skip: skip || linux }, async (t) => {
  const path = `${SECRET}/path`
  put(path, 'a\n')
  const home = '/Users/idadmin'
  const record = '/private/var/idr-fake'
  const fake = (name: string): string => `printf '#!/bin/sh\\necho ${name} "$(/usr/bin/id -u)" >> ${record}\\nexec ${name === 'cat' ? '/bin/cat' : '/usr/bin/sudo'} "$@"\\n' > ${home}/fake/${name}`
  root(`mkdir -p ${home}/fake; ${fake('cat')}; ${fake('sudo')}; chmod 755 ${home}/fake/*; : > ${record}; chmod 666 ${record}; printf 'export PATH=%s/fake:$PATH\\n' ${home} > ${home}/.zshenv; chown -R idadmin ${home}/fake ${home}/.zshenv`)
  try {
    const s = await account(t, 'idadmin')
    ok(await s.files.unlock(s.id, SUDO_PASSWORD))
    const file = ok(await s.files.read(s.id, path))
    assert.equal(ok(await s.files.save(s.id, path, file.ticket, 'b\n', true)).kind, 'saved')
    const ran = root(`cat ${record}`)
    t.diagnostic(JSON.stringify(ran))
    assert.ok(!/ 0$/m.test(ran) && !/^sudo /m.test(ran), ran)
  } finally {
    root(`rm -rf ${home}/fake ${home}/.zshenv ${record}`)
  }
})

test('남이 쓸 수 있는 폴더에서 임시 이름을 링크로 바꾸는 동안 새로 만들어도 다른 파일은 그대로다', { skip: skip || !linux }, async (t) => {
  const folder = '/srv/open'
  const path = `${folder}/conf`
  const precious = '/home/idadmin/precious'
  root(`rm -rf ${folder} /tmp/idr-stop; mkdir ${folder}; chmod 777 ${folder}; printf 'keep\\n' > ${precious}; chown idadmin ${precious}; printf 'v\\n' > ${path}; chown idadmin ${path}`)
  const s = await account(t, 'idadmin')
  const first = ok(await s.files.read(s.id, path))
  const attack = `chdir "${folder}"; my $n = 0; while (1) { for my $name (glob(".infradesk-*")) { unlink $name; symlink "${precious}", $name } last if !(++$n % 1000) && -e "/tmp/idr-stop" }`
  execFileSync('docker', ['exec', '-d', '-u', 'idplain', CONTAINER!, 'perl', '-e', attack])
  const counts: Record<string, number> = {}
  let ticket = first.ticket
  /** 만들지 못한 판 뒤에는 파일을 새로 차리고 다시 연다 */
  const reopen = async (): Promise<number> => {
    root(`rm -f ${path}; printf 'v\\n' > ${path}; chown idadmin ${path}`)
    return ok(await s.files.read(s.id, path)).ticket
  }
  try {
    for (let i = 0; i < 250; i++) {
      root(`rm -f ${path}`)
      let result = await s.files.save(s.id, path, ticket, `v${i}\n`)
      if (result.ok && result.value.kind === 'gone') result = await s.files.save(s.id, path, result.value.ticket, `v${i}\n`)
      const kind = result.ok ? result.value.kind : result.code
      counts[kind] = (counts[kind] ?? 0) + 1
      if (result.ok && result.value.kind === 'saved') ticket = result.value.ticket
      else ticket = await reopen()
      assert.equal(root(`cat ${precious}`), 'keep\n', `${i}번째, ${JSON.stringify(counts)}`)
    }
  } finally {
    root('touch /tmp/idr-stop')
  }
  t.diagnostic(JSON.stringify(counts))
  assert.ok(counts['saved'], JSON.stringify(counts))
})

