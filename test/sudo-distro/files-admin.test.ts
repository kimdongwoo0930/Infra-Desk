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

test('지우는 동안 남이 안의 폴더를 링크로 바꿔도 밖의 파일은 그대로다', { skip: off }, async (t) => {
  const s = await ready(t, 'idadmin')
  for (let round = 0; round < 5; round++) {
    root(`rm -rf ${WORK}/race ${OUTSIDE}/big
mkdir -p ${WORK}/race/mine ${OUTSIDE}/big
chown idplain ${WORK}/race/mine
i=0; while [ $i -lt 300 ]; do printf v > ${OUTSIDE}/big/f$i; i=$((i+1)); done
mkdir ${WORK}/race/mine/d; i=0; while [ $i -lt 300 ]; do printf x > ${WORK}/race/mine/d/f$i; i=$((i+1)); done
chown -R idplain ${WORK}/race/mine`)
    // idplain은 자기 폴더 안의 d를 진짜 폴더와 링크로 계속 바꾼다
    execFileSync('docker', ['exec', '-d', '-u', 'idplain', CONTAINER!, 'sh', '-c', `cd ${WORK}/race/mine; n=0; while [ -d . ] && [ $n -lt 20000 ]; do mv d real 2>/dev/null; ln -s ${quote(`${OUTSIDE}/big`)} d 2>/dev/null; rm d 2>/dev/null; mv real d 2>/dev/null; n=$((n+1)); done`])
    const look = ok(await s.files.work.removeLook(s.id, [`${WORK}/race`], true))
    await s.files.work.remove(s.id, look.ticket)
    assert.equal(root(`ls ${OUTSIDE}/big | wc -l`).trim(), '300', `${round}번째`)
  }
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
