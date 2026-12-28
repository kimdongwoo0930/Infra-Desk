// 파일 작업을 진짜 sudo로, root의 폴더에서. 진짜 root로 지우는 시험이라 버려지는 컨테이너에서만 돈다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { code, ok } from '../helpers/files'
import { account, CONTAINER, linux, quote, root, skip, SUDO_PASSWORD } from './at'

const off = skip || !linux
const WORK = '/srv/idr-admin'
const OUTSIDE = '/srv/idr-outside'

/** root만 쓰는 폴더를 차린다. 링크는 밖의 폴더를 가리킨다 */
async function ready(t: TestContext, user: 'idadmin' | 'idnopass') {
  root(`rm -rf ${WORK} ${OUTSIDE}
mkdir -p ${WORK}/tree/sub ${OUTSIDE}
chmod 755 ${WORK} ${OUTSIDE}
printf 'keep\\n' > ${OUTSIDE}/keep
printf 'a\\n' > ${WORK}/conf; chmod 640 ${WORK}/conf
ln -s ${OUTSIDE} ${WORK}/tree/out
ln -s ${OUTSIDE} ${WORK}/tree/sub/.out
cd ${WORK}/tree/sub
for name in "it's \\$(touch pwned)" '-rf' 'a b' '.x' '..dots' "$(printf 'line\\nbreak')"; do printf 'x\\n' > "./$name"; mkdir "./d$name"; done`)
  const s = await account(t, user)
  if (user === 'idadmin') ok(await s.files.unlock(s.id, SUDO_PASSWORD))
  const intact = (): void => assert.equal(root(`cat ${OUTSIDE}/keep`), 'keep\n')
  return { ...s, intact }
}

for (const user of ['idadmin', 'idnopass'] as const) {
  test(`${user}: root의 폴더에 만들고, 이름을 바꾸고, 붙여넣고, 지운다`, { skip: off }, async (t) => {
    const s = await ready(t, user)
    assert.equal(code(await s.files.work.create(s.id, WORK, 'new', 'file')), 'need-admin')
    assert.equal(ok(await s.files.work.create(s.id, WORK, 'new', 'file', true)), `${WORK}/new`)
    assert.equal(code(await s.files.work.rename(s.id, `${WORK}/conf`, 'other')), 'need-admin')
    ok(await s.files.work.rename(s.id, `${WORK}/conf`, 'other', true))
    assert.equal(code(await s.files.work.paste(s.id, `${WORK}/tree`, WORK, 'rename')), 'need-admin')
    ok(await s.files.work.paste(s.id, `${WORK}/other`, WORK, 'rename', true))
    // 소유자와 권한이 그대로
    assert.equal(root(`stat -c '%U %a' '${WORK}/other (1)'`), 'root 640\n')
    ok(await s.files.work.paste(s.id, `${WORK}/tree`, WORK, 'rename', true))
    root(`[ -L '${WORK}/tree (1)/out' ]`)

    const paths = [`${WORK}/tree`, `${WORK}/tree (1)`, `${WORK}/new`]
    assert.equal(code(await s.files.work.removeLook(s.id, paths)), 'need-admin')
    const look = ok(await s.files.work.removeLook(s.id, paths, true))
    assert.equal(look.admin, true)
    assert.deepEqual(ok(await s.files.work.remove(s.id, look.ticket)).failed, [])
    assert.equal(root(`ls -A ${WORK} | LC_ALL=C sort`), 'other\nother (1)\n')
    s.intact()
  })
}

// busybox(Alpine)까지: 이름이 그대로 root의 명령에 실린다
test('줄바꿈, \\, 제어 문자, 따옴표가 든 이름도 관리자 권한으로 이름을 바꾸고 살펴보고 지운다', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  const names = ['line\nbreak', 'back\\slash\\n', 'ctl\x01\x1b[31m\r\t', `q'u"o $(touch pwned)`]
  const odd = `${WORK}/odd`
  const paths = names.map((name) => `${odd}/${name}`)
  root(`mkdir ${odd}; ${paths.map((path) => `mkdir ${quote(path)}; : > ${quote(`${path}/${names[0]}`)}; : > ${quote(`${path}.f`)}`).join('; ')}`)
  for (const [index, path] of paths.entries()) ok(await s.files.work.rename(s.id, `${path}.f`, `renamed${index}`, true))
  const look = ok(await s.files.work.removeLook(s.id, paths, true))
  assert.deepEqual(ok(await s.files.work.remove(s.id, look.ticket)).failed, [])
  assert.equal(root(`ls -A ${odd} | LC_ALL=C sort`), names.map((_, index) => `renamed${index}\n`).join(''))
  s.intact()
})

for (const user of ['idadmin', 'idnopass'] as const) {
  test(`${user}: 관리자 권한으로 덮어쓰면 소유자와 권한이 남고 내용만 바뀐다. 링크를 거친 폴더도`, { skip: off }, async (t) => {
    const s = await ready(t, user)
    root(`mkdir ${WORK}/to; printf 'new\\n' > ${WORK}/src; chmod 644 ${WORK}/src
printf 'old\\n' > ${WORK}/to/src; chown idplain ${WORK}/to/src; chmod 600 ${WORK}/to/src; ln -s to ${WORK}/link`)
    assert.equal(code(await s.files.work.paste(s.id, `${WORK}/src`, `${WORK}/to`, 'overwrite')), 'need-admin')
    for (const folder of ['to', 'link']) {
      root(`printf 'old\\n' > ${WORK}/to/src`)
      assert.equal(ok(await s.files.work.paste(s.id, `${WORK}/src`, `${WORK}/${folder}`, 'overwrite', true)), `${WORK}/${folder}/src`)
      assert.equal(root(`cat ${WORK}/to/src; stat -c '%U %a' ${WORK}/to/src; ls -A ${WORK}/to`), 'new\nidplain 600\nsrc\n', folder)
    }
  })
}

test('지우는 동안 남이 안의 폴더를 링크로 바꿔도 밖의 파일은 그대로다', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  // 러너가 빠르면 안 겹치는 판이 있다. 겹친 판이 셋 나올 때까지 돈다(40판, 90초까지)
  let overlapped = 0
  const began = Date.now()
  for (let round = 0; round < 40 && overlapped < 3 && Date.now() - began < 90_000; round++) {
    root(`rm -rf ${WORK}/race ${OUTSIDE}/big /tmp/idr-race-*
mkdir -p ${WORK}/race/mine ${OUTSIDE}/big
chown idplain ${WORK}/race/mine
i=0; while [ $i -lt 300 ]; do printf v > ${OUTSIDE}/big/f$i; i=$((i+1)); done
mkdir ${WORK}/race/mine/d; i=0; while [ $i -lt 2000 ]; do printf x > ${WORK}/race/mine/d/f$i; i=$((i+1)); done
chown -R idplain ${WORK}/race/mine`)
    // idplain은 자기 폴더 안의 d를 진짜 폴더와 링크로 계속 바꾼다. 바꾼 횟수를 적고, 멈추라는 파일이 생기면 끝낸다
    execFileSync('docker', ['exec', '-d', '-u', 'idplain', CONTAINER!, 'sh', '-c', `cd ${WORK}/race/mine; n=0; while [ ! -e /tmp/idr-race-stop ] && [ -d . ]; do mv d real 2>/dev/null; ln -s ${quote(`${OUTSIDE}/big`)} d 2>/dev/null && { n=$((n+1)); echo $n > /tmp/idr-race-count; }; rm d 2>/dev/null; mv real d 2>/dev/null; done; : > /tmp/idr-race-done`])
    const count = (): number => Number(root('cat /tmp/idr-race-count 2>/dev/null || echo 0'))
    try {
      const look = ok(await s.files.work.removeLook(s.id, [`${WORK}/race`], true))
      const before = count()
      await s.files.work.remove(s.id, look.ticket)
      if (count() > before) overlapped++
    } finally {
      // 끝난 것을 보고 다음 판으로. 남아 있으면 다음 판을 차리는 것과 부딪힌다
      root(': > /tmp/idr-race-stop; i=0; while [ ! -e /tmp/idr-race-done ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; [ -e /tmp/idr-race-done ]')
    }
    assert.equal(root(`ls ${OUTSIDE}/big | wc -l`).trim(), '300', `${round}번째`)
  }
  assert.ok(overlapped > 0, '바꿔치기가 지우는 동안 한 번도 겹치지 않았어요')
})

test('로그인 폴더가 bind mount로 이름이 둘이면 다른 이름으로도 지우거나 바꾸지 않는다', { skip: off }, async (t) => {
  assert.equal(root('[ /srv/bind-a/me -ef /srv/bind-b/me ] && echo same'), 'same\n')
  const s = await account(t, 'idbind')
  assert.equal(code(await s.files.work.removeLook(s.id, ['/srv/bind-b/me'])), 'protected')
  assert.equal(code(await s.files.work.rename(s.id, '/srv/bind-b/me', 'idr-renamed')), 'protected')
  root('[ -d /srv/bind-a/me/.ssh ]')
})

test('root 로그인으로 긴 경로를 많이 골라도 지우지 않는 곳과 연결된 디스크가 걸린다', { skip: off }, async (t) => {
  root(`rm -rf /srv/idr-many; mkdir -p /srv/idr-many /srv/outer/mnt; printf d > /srv/outer/mnt/on-disk
i=0; while [ $i -lt 500 ]; do : > /srv/idr-many/${'n'.repeat(70)}$i; i=$((i+1)); done`)
  const s = await account(t, 'root')
  const many = Array.from({ length: 500 }, (_, i) => `/srv/idr-many/${'n'.repeat(70)}${i}`)
  for (const extra of ['/etc/ssh', '/srv/outer']) assert.equal(code(await s.files.work.removeLook(s.id, [...many, extra])), 'protected', extra)
  const look = ok(await s.files.work.removeLook(s.id, many))
  assert.deepEqual(ok(await s.files.work.remove(s.id, look.ticket)).failed, [])
  assert.equal(root('ls -A /srv/idr-many'), '')
})

test('링크를 거친 폴더: root의 링크면 되고, 남의 링크나 남이 바꿀 수 있는 진짜 폴더면 거절', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  root(`mkdir -p ${WORK}/real ${WORK}/open; chmod 777 ${WORK}/open; mkdir ${WORK}/open/inner
ln -s real ${WORK}/by-root; ln -s open/inner ${WORK}/to-open; ln -s real ${WORK}/theirs; chown -h idplain ${WORK}/theirs`)
  assert.equal(ok(await s.files.work.create(s.id, `${WORK}/by-root`, 'x', 'file', true)), `${WORK}/by-root/x`)
  assert.equal(ok(await s.files.work.rename(s.id, `${WORK}/by-root/x`, 'y', true)).to, `${WORK}/by-root/y`)
  const look = ok(await s.files.work.removeLook(s.id, [`${WORK}/by-root/y`], true))
  assert.deepEqual(ok(await s.files.work.remove(s.id, look.ticket)).failed, [])
  for (const via of ['theirs', 'to-open']) assert.equal(code(await s.files.work.create(s.id, `${WORK}/${via}`, 'x', 'file', true)), 'unsafe-folder', via)
  assert.equal(root(`ls -A ${WORK}/real ${WORK}/open/inner`), `${WORK}/open/inner:\n\n${WORK}/real:\n`)
})

test('관리자 권한이거나 root 로그인이면 지우지 않는 곳이 더 많다', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  const rootLogin = await account(t, 'root')
  root('mkdir -p /usr/local/idr && printf x > /usr/local/idr/f')
  for (const path of ['/etc/ssh', '/etc/passwd', '/etc/sudoers.d', '/usr/share', '/lib/modules', '/home/idplain']) {
    // 없는 곳은 건너뛴다
    if (root(`[ -e ${path} ] && echo y || true`) === '') continue
    assert.equal(code(await s.files.work.removeLook(s.id, [path], true)), 'protected', path)
    assert.equal(code(await rootLogin.files.work.removeLook(rootLogin.id, [path])), 'protected', path)
    assert.equal(code(await s.files.work.rename(s.id, path, 'idr-renamed', true)), 'protected', path)
    assert.equal(code(await rootLogin.files.work.rename(rootLogin.id, path, 'idr-renamed')), 'protected', path)
  }
  const look = ok(await s.files.work.removeLook(s.id, ['/usr/local/idr'], true))
  assert.deepEqual(ok(await s.files.work.remove(s.id, look.ticket)).failed, [])
})

test('관리자 복사를 취소하면 cp가 멈추고 치워진다', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  root(`mkdir ${WORK}/many; cd ${WORK}/many; seq 50000 | xargs touch`)
  const running = s.files.work.paste(s.id, `${WORK}/many`, WORK, 'rename', true)
  for (let i = 0; i < 500 && !root(`ls -A ${WORK}`).includes('.infradesk-'); i++) await new Promise((done) => setTimeout(done, 20))
  s.files.work.pasteCancel(s.id)
  assert.equal(code(await running), 'cancelled')
  assert.equal(root(`ls -A ${WORK} | grep -c -e infradesk -e 'many (' || true`).trim(), '0')
})
