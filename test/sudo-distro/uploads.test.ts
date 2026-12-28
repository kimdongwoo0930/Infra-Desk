// 업로드의 덮어쓰기 글을 배포판의 /bin/sh(dash, busybox ash, bash)로. 컨테이너에서만 돈다. sudo는 쓰지 않는다
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { replaceScript, runningScript } from '../../src/main/commands/files/common/replace'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { slowProxy } from '../helpers/slow-proxy'
import { tempDir } from '../helpers/temp'
import { transfersAt } from '../transfer/setup'
import { CI, linux, put, quote, root, SERVER_HOSTKEY, SERVER_KEY, SERVER_PORT } from './at'

const skip = CI !== 'true' || !linux

test('올려서 덮어써도 inode, 주인, 권한이 그대로다', { skip }, async (t) => {
  root('rm -rf /srv/up && mkdir -p /srv/up && printf old > /srv/up/a && chmod 640 /srv/up/a && chown -R idplain /srv/up')
  const before = root('stat -c "%i %U %a" /srv/up/a')
  const s = await transfersAt(t, Number(SERVER_PORT), `[127.0.0.1]:${SERVER_PORT} ${SERVER_HOSTKEY}\n`, { kind: 'key-path', path: SERVER_KEY! }, {}, 'idplain')
  const pc = realpathSync(tempDir())
  mkdirSync(join(pc, 'd'))
  writeFileSync(join(pc, 'a'), 'new content')
  writeFileSync(join(pc, 'd', 'b'), 'b')
  const look = ok(await s.transfers.lookUpload(s.id, '/srv/up', [join(pc, 'a'), join(pc, 'd')]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  const lines = await s.settled()
  assert.deepEqual(lines.map((line) => [line.state, line.message]), [['done', undefined], ['done', undefined]])
  assert.equal(root('stat -c "%i %U %a" /srv/up/a'), before)
  assert.equal(root('cat /srv/up/a /srv/up/d/b; ls -A /srv/up'), 'new contentba\nd\n')
})

test('비운 뒤에 디스크가 꽉 차면 임시 파일이 온전히 남고, 묶음의 앞의 것은 된다', { skip }, () => {
  // /small은 2MB짜리 tmpfs
  root('rm -rf /small/r && mkdir /small/r && printf old > /small/r/a && printf old > /small/r/b && printf new > /small/r/ta && head -c 1500000 /dev/zero > /small/r/tb')
  const script = replaceScript([{ temp: '/small/r/ta', target: '/small/r/a' }, { temp: '/small/r/tb', target: '/small/r/b' }, { temp: '/small/r/none', target: '/small/r/a' }], { start: 'S', done: 'D' })
  assert.equal(root(`sh -c ${quote(script.script)} 2>/dev/null`), 'S\nD 0 0\nD 1 13\nD 2 10\n')
  assert.equal(root('cat /small/r/a; echo; wc -c < /small/r/tb; ls /small/r'), 'new\n1500000\na\nb\ntb\ntb.began\n')
})

test('남도 쓸 수 있는 폴더에서 다른 계정이 임시 이름을 링크와 계속 바꿔도 내 비밀 파일이 옮겨 담기지 않는다', { skip, timeout: 60_000 }, async (t) => {
  root('rm -rf /srv/shared /srv/swap && mkdir -p /srv/shared /srv/swap && printf PRIVATE > /srv/swap/secret && chown idplain /srv/swap/secret && chmod 600 /srv/swap/secret && chmod 755 /srv/swap && chmod 777 /srv/shared && chown idplain /srv/shared')
  // nobody가 할 수 있는 것: 폴더의 이름을 옮기고 링크를 놓는 것
  put(
    '/srv/swap/attack.sh',
    [
      'i=0',
      'while [ ! -e /srv/swap/stop ] && [ $i -lt 2000000 ]; do',
      'i=$((i+1))',
      'for p in /srv/shared/.infradesk-*; do',
      '[ -e "$p" ] || continue',
      'mv "$p" /srv/shared/aside 2>/dev/null || continue',
      'ln -s /srv/swap/secret "$p" 2>/dev/null',
      'rm -f "$p"; mv /srv/shared/aside "$p" 2>/dev/null',
      'done',
      'done'
    ].join('\n')
  )
  root('chmod 644 /srv/swap/attack.sh; su nobody -s /bin/sh -c "sh /srv/swap/attack.sh" </dev/null >/dev/null 2>&1 &')
  t.after(() => void root('touch /srv/swap/stop'))
  const s = await transfersAt(t, Number(SERVER_PORT), `[127.0.0.1]:${SERVER_PORT} ${SERVER_HOSTKEY}\n`, { kind: 'key-path', path: SERVER_KEY! }, {}, 'idplain')
  const pc = realpathSync(tempDir())
  for (let n = 0; n < 40; n++) {
    root('printf old > /srv/shared/page && chown idplain /srv/shared/page && chmod 644 /srv/shared/page')
    writeFileSync(join(pc, 'page'), `page ${n}`)
    const look = ok(await s.transfers.lookUpload(s.id, '/srv/shared', [join(pc, 'page')]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
    await s.settled()
    assert.notEqual(root('cat /srv/shared/page'), 'PRIVATE', `${n}번째`)
  }
})

test('임시 폴더가 남이 쓸 수 있는 내 폴더로 가는 링크면 권한을 바꾸지 않고 거절한다', { skip }, () => {
  root('rm -rf /srv/trap && mkdir -p /srv/trap/mine && chmod 775 /srv/trap/mine && printf new > /srv/trap/mine/t && printf old > /srv/trap/a && ln -s mine /srv/trap/tmp')
  const script = replaceScript([{ temp: '/srv/trap/tmp/t', target: '/srv/trap/a' }], { start: 'S', done: 'D' })
  assert.equal(root(`sh -c ${quote(script.script)} 2>/dev/null`), 'S\nD 0 15\n')
  assert.equal(root('stat -c %a /srv/trap/mine; cat /srv/trap/a; echo; ls /srv/trap/mine'), '775\nold\nt\n')
})

test('앞의 덮어쓰기가 아직 도는지 pid와 그 지금 폴더의 이름으로 안다', { skip }, () => {
  const dir = `/srv/run/.infradesk-${'a'.repeat(24)}`
  root(`rm -rf /srv/run && mkdir -p ${dir} && cd ${dir} && { sh -c 'echo $$ > run; exec sleep 30' >/dev/null 2>&1 & } ; sleep 1`)
  const script = runningScript(dir, { done: 'D' }).script
  const ask = (): string => root(`sh -c ${quote(script)}`)
  assert.equal(ask(), '')
  root(`kill "$(cat ${dir}/run)"; sleep 1`)
  assert.equal(ask(), 'D\n')
  // 죽었는데 부모가 거두지 않은 좀비(init 없이 띄운 컨테이너). kill -0은 되고 지금 폴더는 읽히지 않는다
  root(`cd ${dir} && { sh -c 'sleep 1 & echo $! > run; exec sleep 30' >/dev/null 2>&1 & } ; sleep 2`)
  assert.equal(root(`cut -d" " -f3 "/proc/$(cat ${dir}/run)/stat"; kill -0 "$(cat ${dir}/run)" && echo there`), 'Z\nthere\n')
  assert.equal(ask(), 'D\n')
  // 그 pid를 다른 곳의 프로세스가 쓰고 있다
  root(`cd / && { sh -c 'echo $$ > ${dir}/run; exec sleep 30' >/dev/null 2>&1 & } ; sleep 1`)
  assert.equal(ask(), 'D\n')
})

test('한 글이 폴더 여럿을 덮을 때 뒤의 폴더도 처음부터 도는 것으로 보인다', { skip, timeout: 60_000 }, () => {
  const [one, two] = ['b', 'c'].map((letter) => `/srv/two/.infradesk-${letter.repeat(24)}`)
  root(`rm -rf /srv/two && mkdir -p /srv/two/bin ${one} ${two} && chmod 700 ${one} ${two} && printf new > ${one}/t && printf new > ${two}/t && printf old > /srv/two/a && printf old > /srv/two/b`)
  put('/srv/two/bin/cat', '#!/bin/sh\n[ ! -e /srv/two/slow ] || sleep 3\nexec /bin/cat "$@"\n')
  const script = replaceScript([{ temp: `${one}/t`, target: '/srv/two/a' }, { temp: `${two}/t`, target: '/srv/two/b' }], { start: 'S', done: 'D' }).script
  root(`chmod 755 /srv/two/bin/cat && touch /srv/two/slow && { PATH=/srv/two/bin:$PATH sh -c ${quote(script)} >/srv/two/out 2>&1 & } ; sleep 1`)
  assert.equal(root(`sh -c ${quote(runningScript(two!, { done: 'D' }).script)}`), '')
  root('sleep 7')
  assert.equal(root(`sh -c ${quote(runningScript(two!, { done: 'D' }).script)}`), 'D\n')
  assert.equal(root(`cat /srv/two/a /srv/two/b; echo; ls -A ${one} ${two}; cat /srv/two/out`), `newnew\n${one}:\n\n${two}:\nS\nD 0 0\nD 1 0\n`)
})

test('덮어쓰다 끊긴 것과 받다 끊긴 것을 이어서 한다(배포판의 head와 sha256sum)', { skip, timeout: 60_000 }, async (t) => {
  const size = 12 * 1024 * 1024
  root('rm -rf /srv/resume && mkdir -p /srv/resume && printf old > /srv/resume/big && chown -R idplain /srv/resume')
  const proxy = await slowProxy(t, Number(SERVER_PORT), { rate: size, downRate: size })
  const s = await transfersAt(t, proxy.port, `[127.0.0.1]:${proxy.port} ${SERVER_HOSTKEY}\n`, { kind: 'key-path', path: SERVER_KEY! }, { resumeMin: 1024 * 1024 }, 'idplain')
  const pc = join(realpathSync(tempDir()), 'big')
  writeFileSync(pc, randomBytes(size))
  const line = () => s.transfers.list().at(-1)!
  /** 반에서 끊고 눌러서 이어 한다. 이어 한 뒤에 건넌 양 */
  const cutAndResume = async (way: 'up' | 'down'): Promise<number> => {
    await until(() => line().bytesDone >= size / 2, '반쯤', 20_000)
    proxy.cut()
    await until(() => line().state === 'paused', '멈춤')
    const before = proxy.moved[way]
    s.transfers.resume(line().id)
    await until(() => !['waiting', 'running', 'paused'].includes(line().state), '끝남', 20_000)
    assert.deepEqual([line().state, line().message], ['done', undefined])
    return proxy.moved[way] - before
  }
  const look = ok(await s.transfers.lookUpload(s.id, '/srv/resume', [pc]))
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  assert.ok((await cutAndResume('up')) < size * 0.8)
  const sum = createHash('sha256').update(readFileSync(pc)).digest('hex')
  assert.equal(root('sha256sum < /srv/resume/big; ls -A /srv/resume'), `${sum}  -\nbig\n`)

  const down = ok(await s.transfers.look(s.id, ['/srv/resume/big']))
  ok(await s.transfers.start(s.id, down.ticket, []))
  assert.ok((await cutAndResume('down')) < size * 0.8)
  assert.equal(createHash('sha256').update(readFileSync(join(s.into, 'big'))).digest('hex'), sum)
})
