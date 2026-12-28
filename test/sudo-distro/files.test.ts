// 삭제와 복사의 글을 배포판마다(alpine은 busybox의 rm, cp, find, du). 일반 계정과 root로 로그인한 계정.
// 진짜로 지우는 시험이라 버려지는 컴퓨터(CI)에서만 돈다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { code, ok } from '../helpers/files'
import { account, linux, quote, root, skip } from './at'

/** 그 계정의 로그인 폴더 안에 일할 폴더를 차린다. 링크는 밖의 폴더를 가리킨다 */
async function ready(t: TestContext, user: string) {
  const home = root(`eval 'cd ~${user} && pwd -P'`).trim()
  const work = `${home}/idr-work`
  const outside = `${home}/idr-outside`
  root(`rm -rf ${quote(work)} ${quote(outside)}
mkdir -p ${quote(work)}/src ${quote(work)}/to ${quote(outside)}
printf 'keep\\n' > ${quote(outside)}/keep
printf 'secret\\n' > ${quote(work)}/src/.env; chmod 600 ${quote(work)}/src/.env
ln -s ${quote(outside)} ${quote(work)}/src/out
cd ${quote(work)}/src
for name in "it's \\$(touch pwned)" '-rf' 'a b' "$(printf 'line\\nbreak')" "$(printf '\\341\\204\\222\\341\\205\\241\\341\\206\\253')"; do printf 'x\\n' > "./$name"; done
chown -R ${user} ${quote(work)} ${quote(outside)}`)
  const s = await account(t, user)
  const remove = async (...paths: string[]) => {
    const look = ok(await s.files.work.removeLook(s.id, paths))
    const count = ok(await s.files.work.removeCount(s.id, look.ticket))
    return { count, result: ok(await s.files.work.remove(s.id, look.ticket)) }
  }
  const listing = (path: string): string => root(`cd ${quote(path)} && find . | LC_ALL=C sort`)
  const intact = (): void => assert.equal(root(`cat ${quote(outside)}/keep`), 'keep\n')
  return { ...s, home, work, outside, remove, listing, intact }
}

const mode = (path: string): string => root(linux ? `stat -c %a ${quote(path)}` : `stat -f %Lp ${quote(path)}`).trim()

/** 끝나지 않을 때 서버에서 무엇이 누구를 기다리는지 */
const stuckReport = (): string =>
  root(`exec 2>&1
ps -ef --forest | cut -c1-220 || true
for p in /proc/[0-9]*; do
  c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null | cut -c1-160)
  case $c in
    *sshd*|*sudo*|*/bin/sh*|*'bash -c'*|cat*|*sleep*|*cp\\ *)
      echo "== \${p#/proc/} $c"
      grep -E '^(Name|State|PPid|SigBlk|SigIgn|SigCgt)' $p/status
      echo "pgrp/session: $(sed 's/^.*) //' $p/stat | cut -d' ' -f2-4)"
      echo "wchan: $(cat $p/wchan 2>/dev/null)"
      ls -l $p/fd | sed 's/^.*[0-9][0-9]:[0-9][0-9] //'
      ;;
  esac
done
ls -l /bin/sh
dpkg-query -W dash coreutils openssh-server 2>/dev/null || rpm -q dash bash coreutils openssh-server 2>/dev/null || apk info -v busybox openssh-server
tail -60 /var/log/sshd.log || true`)

/** ms 안에 끝나지 않으면 서버의 모습을 찍고 실패한다 */
async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: ${ms / 1000}초 안에 끝나지 않았어요\n${stuckReport()}`)), ms)))
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

for (const user of ['idplain', 'root']) {
  const off = skip || (user === 'root' && !linux)

  test(`${user}: 폴더를 복사하면 링크는 링크로, 권한은 그대로. 지우면 링크가 가리키는 곳은 남는다`, { skip: off }, async (t) => {
    const s = await ready(t, user)
    const pasted = ok(await s.files.work.paste(s.id, `${s.work}/src`, `${s.work}/to`, 'new'))
    assert.equal(s.listing(pasted), s.listing(`${s.work}/src`))
    assert.equal(mode(`${pasted}/.env`), '600')
    root(`[ -L ${quote(pasted)}/out ]`)
    assert.equal(root(`ls -a ${quote(s.work)}/to`), '.\n..\nsrc\n')
    // 같은 폴더에는 새 이름으로
    assert.equal(ok(await s.files.work.paste(s.id, `${s.work}/src`, s.work, 'rename')), `${s.work}/src (1)`)
    // 파일 위에 파일: 있던 파일의 권한이 남는다
    root(`printf 'old\\n' > ${quote(s.work)}/to/.env; chown ${user} ${quote(s.work)}/to/.env; chmod 640 ${quote(s.work)}/to/.env`)
    ok(await s.files.work.paste(s.id, `${s.work}/src/.env`, `${s.work}/to`, 'overwrite'))
    assert.deepEqual([root(`cat ${quote(s.work)}/to/.env`), mode(`${s.work}/to/.env`)], ['secret\n', '640'])

    const { count, result } = await s.remove(`${s.work}/src`, `${s.work}/to`, `${s.work}/src (1)`)
    assert.ok((count.files > 10 && !count.unknown) === true, JSON.stringify(count))
    assert.deepEqual(result.failed, [])
    assert.equal(root(`ls -A ${quote(s.work)}`), '')
    s.intact()
  })

  test(`${user}: 링크를 거친 폴더의 파일에 덮어쓴다`, { skip: off }, async (t) => {
    const s = await ready(t, user)
    root(`cd ${quote(s.work)} && ln -s to by-link && printf 'old\\n' > to/.env && chown ${user} to/.env && chmod 640 to/.env`)
    ok(await s.files.work.paste(s.id, `${s.work}/src/.env`, `${s.work}/by-link`, 'overwrite'))
    assert.deepEqual([root(`cat ${quote(s.work)}/to/.env`), mode(`${s.work}/to/.env`)], ['secret\n', '640'])
  })

  test(`${user}: / 바로 아래와 로그인 폴더, 그 위는 지우지 않는다`, { skip: off }, async (t) => {
    const s = await ready(t, user)
    for (const path of ['/', '/etc', '/usr', s.home, s.home.slice(0, s.home.lastIndexOf('/')) || '/']) {
      assert.equal(code(await s.files.work.removeLook(s.id, [path])), 'protected', path)
    }
    s.intact()
  })

  test(`${user}: 안에 연결된 디스크가 있는 폴더는 지우지 않는다`, { skip: skip || !linux }, async (t) => {
    // 컨테이너를 띄울 때 /srv/outer/mnt에 tmpfs를 붙인다
    root(`mkdir -p /srv/outer/mnt; printf 'd\\n' > /srv/outer/mnt/on-disk; printf 'f\\n' > /srv/outer/first; chown -R ${user} /srv/outer`)
    const s = await ready(t, user)
    for (const path of ['/srv/outer', '/srv/outer/mnt']) {
      const result = await s.files.work.removeLook(s.id, [path])
      assert.ok(!result.ok && /연결/.test(result.message), JSON.stringify(result))
    }
    assert.equal(root('cat /srv/outer/mnt/on-disk /srv/outer/first'), 'd\nf\n')
  })

  test(`${user}: 복사를 취소하면 서버의 cp가 멈추고 임시 폴더가 지워진다`, { skip: skip || !linux }, async (t) => {
    const s = await ready(t, user)
    // PATH의 앞에 끝나지 않는 cp를 둔다
    root(`printf '#!/bin/sh\\nexec sleep 6173\\n' > /usr/local/bin/cp; chmod 755 /usr/local/bin/cp`)
    const running = (): boolean => root(`for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < "$f" 2>/dev/null; echo; done | grep -cE '^([^ ]*/)?sleep 6173|^([^ ]*/)?coreutils --coreutils-prog-shebang=sleep [^ ]+ 6173' || true`).trim() !== '0'
    const until = async (want: boolean): Promise<void> => {
      for (let i = 0; i < 100 && running() !== want; i++) await new Promise((done) => setTimeout(done, 100))
      if (running() !== want) assert.fail(`${want ? 'cp가 시작하지 않았어요' : 'cp가 남아 있어요'}\n${stuckReport()}`)
    }
    try {
      const pasting = s.files.work.paste(s.id, `${s.work}/src`, `${s.work}/to`, 'new')
      await until(true)
      s.files.work.pasteCancel(s.id)
      assert.equal(code(await within(pasting, 20_000, '취소한 복사')), 'cancelled')
      await until(false)
      assert.equal(root(`ls -A ${quote(s.work)}/to`), '')
    } finally {
      root('rm -f /usr/local/bin/cp')
    }
  })
}

// 살펴보기만 한다(지우는 글까지 가지 않아야 통과)
test('맥: 로그인 폴더를 다른 이름으로 골라도 지우지 않는다', { skip: skip || linux }, async (t) => {
  const s = await account(t, 'idplain')
  const data = '/System/Volumes/Data/Users/idplain'
  for (const path of [data, '/users/idplain', `${data}/.ssh`, `${data}/.ssh/authorized_keys`, '/users/idplain/.SSH']) {
    assert.equal(code(await s.files.work.removeLook(s.id, [path])), 'protected', path)
    assert.equal(code(await s.files.work.rename(s.id, path, 'idr-renamed')), 'protected', path)
  }
  // .ssh 안의 다른 파일은 지울 수 있다
  ok(await s.files.work.removeLook(s.id, [`${data}/.ssh/config`]))
})

// 살펴보기만 한다. 지우는 글까지 가지 않아야 통과
test('맥: 연결된 디스크의 위를 다른 이름으로 골라도 지우지 않는다', { skip: skip || linux }, async (t) => {
  const dir = '/private/var/idr-disk'
  root(`mkdir -p ${dir}/Parent/disk && chmod -R 755 ${dir} && hdiutil create -quiet -size 2m -fs HFS+ -volname idr ${dir}/disk.dmg && hdiutil attach -quiet -nobrowse -mountpoint ${dir}/Parent/disk ${dir}/disk.dmg`)
  t.after(() => root(`hdiutil detach -quiet -force ${dir}/Parent/disk && rm -rf ${dir}`))
  const s = await account(t, 'idplain')
  for (const path of [`${dir}/Parent`, `${dir}/parent`, `/System/Volumes/Data${dir}/Parent`]) {
    const result = await s.files.work.removeLook(s.id, [path])
    assert.deepEqual([code(result), !result.ok && /다른 디스크가 연결/.test(result.message)], ['protected', true], path)
  }
})
