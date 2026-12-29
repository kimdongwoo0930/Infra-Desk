// 저장의 글이 새 내용을 쓰는 중에 연결이 끊기고, 다시 붙어 같은 파일을 저장한다. 진짜 /proc/<pid>/fd/3과 진짜 sudo로.
// 서버의 cat을 바꿔 두는 시험이라 버려지는 컨테이너에서만 돈다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { code, filesAt, ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { slowProxy } from '../helpers/slow-proxy'
import { CI, linux, put, root, SERVER_HOSTKEY, SERVER_KEY, SERVER_PORT, SUDO_PASSWORD } from './at'

const skip = CI !== 'true' || !linux

const HOLD = '/srv/idr-hold'
const OLD = 'old content\n'
const FIRST = 'first content\n'
const SECOND = 'second content\n'
const BUSY = '앞의 저장이 서버에서 아직 끝나지 않았어요. 잠시 뒤에 다시 저장해 주세요'

/**
 * 새 내용(fir로 시작)을 3바이트 쓴 자리에서 go가 생길 때까지 한 번 붙잡는 cat. 진짜 cat을 옮기거나 가려도
 * 돌 수 있게 dd만 쓴다(cat이 다른 이름으로는 돌지 않는 배포판이 있다)
 */
const FAKE_CAT = `#!/bin/sh
d=${HOLD}
if [ $# -gt 0 ]; then for f; do [ "$f" = -- ] || dd if="$f" 2>/dev/null; done; exit 0; fi
if [ -e $d/arm ]; then
  dd bs=1 count=3 of=$d/head.$$ 2>/dev/null; dd if=$d/head.$$ 2>/dev/null
  if [ "$(dd if=$d/head.$$ 2>/dev/null)" = fir ] && mv $d/arm $d/held 2>/dev/null; then
    : > $d/at
    i=0; while [ ! -e $d/go ] && [ $i -lt 1200 ]; do sleep 0.1; i=$((i + 1)); done
  fi
  rm -f $d/head.$$
fi
exec dd 2>/dev/null
`

/** root의 글은 /usr/bin의 cat을, 로그인한 사용자의 글은 /usr/local/bin의 cat을 먼저 찾는다 */
function holding(t: TestContext): void {
  root(`rm -rf ${HOLD}; mkdir -p ${HOLD}; chmod 777 ${HOLD}`)
  put(`${HOLD}/cat`, FAKE_CAT)
  // 되돌리기는 cat을 쓰지 않고, 옮기지 못했으면 진짜 cat을 지우지 않는다
  t.after(() => void root(`touch ${HOLD}/go; rm -f ${HOLD}/arm; if grep -q idr-hold /usr/local/bin/cat 2>/dev/null; then rm -f /usr/local/bin/cat; fi; if [ -e /usr/bin/cat.idr-kept ]; then mv -f /usr/bin/cat.idr-kept /usr/bin/cat; elif grep -q idr-hold /usr/bin/cat 2>/dev/null; then rm -f /usr/bin/cat; fi`))
  root(`chmod 755 ${HOLD}/cat; [ ! -e /usr/bin/cat ] || mv /usr/bin/cat /usr/bin/cat.idr-kept`)
  root(`cp ${HOLD}/cat /usr/bin/cat; mkdir -p /usr/local/bin; cp ${HOLD}/cat /usr/local/bin/cat; : > ${HOLD}/arm`)
}

async function overwriting(t: TestContext, user: 'idadmin' | 'idplain', folder: string) {
  const admin = user === 'idadmin'
  const path = `${folder}/conf`
  root(`rm -rf ${folder}; mkdir -p ${folder}`)
  put(path, OLD)
  root(admin ? `chmod 640 ${path}` : `chown -R ${user} ${folder}; chmod 640 ${path}`)
  const stat = (): string => root(`stat -c '%u %g %a %i' ${path}`).trim()
  const before = stat()

  const proxy = await slowProxy(t, Number(SERVER_PORT), {})
  const knownHosts = `[127.0.0.1]:${proxy.port} ${SERVER_HOSTKEY}\n`
  // 끝을 모르게 만드는 것은 끊기다. 시간 제한이 먼저 끝나지 않게 넉넉히 둔다
  const made = await filesAt(t, proxy.port, { knownHosts, sudo: 'sudo', copyMs: 120_000, saveWait: { pollMs: 200, maxMs: 3000 } }, { kind: 'key-path', path: SERVER_KEY! }, user)
  const { files } = made
  const id = made.saved.id
  /** 끊기면 관리자 권한을 다시 풀어야 할 수 있다 */
  const unlock = async (): Promise<void> => {
    if (admin) ok(await files.unlock(id, SUDO_PASSWORD))
  }
  await unlock()
  const opened = ok(await files.read(id, path))
  const save = (ticket: number, text: string) => files.save(id, path, ticket, text, admin)

  holding(t)
  const first = save(opened.ticket, FIRST)
  await until(() => root(`[ -e ${HOLD}/at ] && echo yes || true`) === 'yes\n', '새 내용을 쓰는 중에 붙잡음', 30_000)
  proxy.cut()
  assert.equal(code(await first), 'unknown')
  assert.equal(root(`cat ${path}`), 'fir')

  // 붙잡힌 동안은 손대지 않는다
  await unlock()
  const second = await save(opened.ticket, SECOND)
  assert.equal(!second.ok && second.message, BUSY, JSON.stringify(second))
  assert.equal(root(`cat ${path}`), 'fir')

  root(`touch ${HOLD}/go`)
  await until(() => root(`cat ${path}`) === FIRST, '앞의 글이 끝까지 씀', 30_000)
  // 앞의 글이 쓴 것은 내 저장이라 다툼으로 묻지 않는다
  const third = await save(opened.ticket, SECOND)
  assert.equal(third.ok && third.value.kind, 'saved', JSON.stringify(third))
  assert.equal(root(`cat ${path}`), SECOND)
  assert.equal(stat(), before)
  assert.equal(root(`ls -A ${folder}`), 'conf\n')
  assert.equal(root(`ls -A /tmp | grep infradesk- || true`), '')
  assert.ok(!JSON.stringify(made.logged).includes(SUDO_PASSWORD))
}

test('관리자 저장이 쓰는 중에 끊기면, 붙잡힌 동안은 다시 저장하지 않고 끝난 뒤의 저장이 온전히 남는다', { skip }, (t) => overwriting(t, 'idadmin', '/srv/secret/held'))

test('일반 권한의 저장이 쓰는 중에 끊겨도 같다', { skip }, (t) => overwriting(t, 'idplain', '/srv/idr-held'))
