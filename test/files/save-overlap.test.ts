// 끝을 모르고 끝난 저장의 글이 서버에서 아직 돌 때 다시 저장하기
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { boxedSshd } from '../helpers/boxed-sshd'
import { code, filesAt, ok } from '../helpers/files'
import { skipSshd } from '../helpers/sftp-sshd'
import type { ServerFilesOptions } from '../../src/main/ssh/files/files'

const OLD = 'old content\n'
const FIRST = 'first content\n'
const SECOND = 'second content\n'

const STAGES = { before: '비우기 전', during: '쓰는 중', compare: '견주기 직전' } as const
type Stage = keyof typeof STAGES

/**
 * 정한 자리에서 go가 생길 때까지 앞의 저장 글을 한 번 붙잡는 가짜 명령.
 * 비우기 전: 옮겨 둔 사본까지 견준 cksum(원래 내용을 두 번째로 읽는 것). 쓰는 중: 새 내용을 조금 쓴 cat. 견주기 직전: 다 쓴 cat
 */
function holding(box: string, stage: Stage) {
  mkdirSync(join(box, 'bin'))
  const [arm, go, held, seen] = ['arm', 'go', 'held', 'seen'].map((name) => join(box, name)) as [string, string, string, string]
  const wait = `i=0; while [ ! -e '${go}' ] && [ $i -lt 400 ]; do /bin/sleep 0.05; i=$((i + 1)); done`
  const take = `/bin/mv '${arm}' '${held}' 2>/dev/null; then echo $PPID > '${held}'`
  const fake = (name: string, body: string): void => writeFileSync(join(box, 'bin', name), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/${name === 'cat' ? 'cat' : '../usr/bin/cksum'} "$@"\nt='${box}/.fake.'$$\n/bin/cat > "$t"\n${body}\n/bin/rm -f "$t"\n`, { mode: 0o755 })
  if (stage === 'before') fake('cksum', `/usr/bin/cksum < "$t"\ncase $(/bin/cat "$t") in old*) if [ ! -e '${seen}' ]; then : > '${seen}'; elif ${take}; ${wait}; fi;; esac`)
  else {
    const output = stage === 'during' ? `/usr/bin/head -c 3 "$t"; ${wait}; /usr/bin/tail -c +4 "$t"` : `/bin/cat "$t"; ${wait}`
    fake('cat', `case $(/bin/cat "$t") in\nfirst*) if ${take}; ${output}; /bin/rm -f "$t"; exit 0; fi;;\nesac\n/bin/cat "$t"`)
  }
  writeFileSync(arm, '')
  const pid = (): number => (existsSync(held) ? Number(readFileSync(held, 'utf8')) : 0)
  const alive = (): boolean => {
    try {
      return pid() > 0 && process.kill(pid(), 0)
    } catch {
      return false
    }
  }
  return {
    pid,
    alive,
    go: () => writeFileSync(go, ''),
    ended: async () => {
      for (let i = 0; i < 200 && alive(); i++) await new Promise((resolve) => setTimeout(resolve, 50))
      assert.ok(!alive(), '앞의 저장 글이 끝나지 않았어요')
      // 붙잡힌 것이 $( )의 하위 셸이면 글은 조금 더 돈다
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/** 저장이 만든 임시 파일 가운데 남은 것. 글에 적힌 이름과 이 PC의 /tmp를 본다 */
const leftIn = (logged: { command: string }[]): string[] => [...new Set(logged.flatMap((entry) => [...entry.command.matchAll(/^(?:from|kept|run)='([^']+)'$/gm)].map((found) => found[1]!)))].filter((path) => existsSync(path))

async function practice(t: TestContext, stage: Stage, saveWait = { pollMs: 50, maxMs: 300 }, uploading?: ServerFilesOptions['uploading']) {
  const server = await boxedSshd(t, { bin: true })
  const path = join(server.box, 'file')
  writeFileSync(path, OLD)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, copyMs: 1500, saveWait, uploading, settleEveryMs: 100 }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const cat = holding(server.box, stage)
  t.after(() => existsSync(server.box) && cat.go())
  const opened = ok(await made.files.read(made.saved.id, path))
  const save = (ticket: number, text: string) => made.files.save(made.saved.id, path, ticket, text)
  /** 화면에서 저장하고, 다툼을 물으면 덮어쓴다 */
  const userSaves = async (text: string) => {
    const result = await save(opened.ticket, text)
    if (result.ok && result.value.kind === 'conflict') return { asked: true, result: await save(result.value.ticket, text) }
    return { asked: false, result }
  }
  return { ...made, server, path, cat, opened, save, userSaves, content: () => readFileSync(path, 'utf8') }
}

const BUSY = '앞의 저장이 서버에서 아직 끝나지 않았어요. 잠시 뒤에 다시 저장해 주세요'

for (const stage of Object.keys(STAGES) as Stage[]) {
  test(`앞의 저장 글을 ${STAGES[stage]}에 두면 손대지 않고, 끝난 뒤의 저장이 온전히 남는다`, { skip: skipSshd }, async (t) => {
    const { cat, save, opened, userSaves, content, logged } = await practice(t, stage)
    assert.equal(code(await save(opened.ticket, FIRST)), 'unknown')
    assert.ok(cat.alive(), '붙잡히지 않았어요')
    const before = content()
    const second = await save(opened.ticket, SECOND)
    assert.equal(!second.ok && second.message, BUSY)
    assert.equal(content(), before)
    cat.go()
    await cat.ended()
    // 앞의 글은 끝까지 했다. 그것은 내 저장이라 다툼으로 묻지 않는다
    assert.equal(content(), FIRST)
    const third = await userSaves(SECOND)
    assert.equal(third.result.ok && third.result.value.kind, 'saved')
    assert.equal(third.asked, false)
    assert.equal(content(), SECOND)
    assert.deepEqual(leftIn(logged), [])
  })

  test(`앞의 저장 글을 ${STAGES[stage]}에 두고 저장하면 끝나기를 기다렸다가 저장한다`, { skip: skipSshd }, async (t) => {
    const { cat, save, opened, content, logged } = await practice(t, stage, { pollMs: 50, maxMs: 15_000 })
    assert.equal(code(await save(opened.ticket, FIRST)), 'unknown')
    setTimeout(cat.go, 500)
    const second = await save(opened.ticket, SECOND)
    assert.equal(second.ok && second.value.kind, 'saved', JSON.stringify(second))
    await cat.ended()
    assert.equal(content(), SECOND)
    assert.deepEqual(leftIn(logged), [])
  })
}

test('앞의 글이 끝났고 파일이 남의 내용이면 지금처럼 묻는다', { skip: skipSshd }, async (t) => {
  const { cat, save, opened, userSaves, content, path } = await practice(t, 'compare')
  assert.equal(code(await save(opened.ticket, FIRST)), 'unknown')
  cat.go()
  await cat.ended()
  writeFileSync(path, 'someone else\n')
  const next = await userSaves(SECOND)
  assert.equal(next.asked, true)
  assert.equal(content(), SECOND)
})

test('견주는 중인 글이 있으면 다시 붙어서 살필 때 저장됐다고 하지 않고, 사본을 지우지 않는다', { skip: skipSshd }, async (t) => {
  const { cat, save, opened, files, saved, path, logged, data, server } = await practice(t, 'compare')
  assert.equal(code(await save(opened.ticket, FIRST)), 'unknown')
  // 업로드가 묻는 것: 앞의 글이 돌고 있다
  const run = async (script: { script: string }) => {
    const ran = spawnSync('/bin/sh', ['-c', script.script], { encoding: 'utf8' })
    return { ok: true as const, stdout: ran.stdout, exit: ran.status }
  }
  const writing = async (): Promise<string[]> => [...(await files.writing(data.servers.get(saved.id)!, { run }, [path, `${server.box}/other`]))]
  assert.ok(files.holds(saved.id, path))
  assert.deepEqual(await writing(), [path])
  assert.equal(await files.settle(saved.id, path), null)
  const kept = leftIn(logged)
  assert.equal(kept.length, 3, String(kept))
  cat.go()
  await cat.ended()
  assert.deepEqual(await writing(), [])
  assert.ok(!files.holds(saved.id, path))
  assert.equal((await files.settle(saved.id, path))?.kind, 'saved')
  assert.deepEqual(leftIn(logged), [])
})

test('업로드가 그 파일을 덮는 중이면 저장하지 않는다', { skip: skipSshd }, async (t) => {
  const asked: string[] = []
  const { save, opened, content, path } = await practice(t, 'compare', { pollMs: 50, maxMs: 200 }, async (_server, _asker, target) => (asked.push(target), true))
  const result = await save(opened.ticket, SECOND)
  assert.equal(!result.ok && result.message, BUSY)
  assert.equal(content(), OLD)
  assert.ok(asked.length > 1 && asked.every((target) => target === path))
})
