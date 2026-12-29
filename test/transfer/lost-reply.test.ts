// 덮어쓰기는 서버에서 시작했는데 답을 못 받고 끊기면, 돌지 않은 것으로 보지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { boxedSshd, skipBoxed } from '../helpers/boxed-sshd'
import { code, filesAt, ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { slowProxy } from '../helpers/slow-proxy'
import { boxed } from './setup'

const MB = 1024 * 1024
const wait = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))

/** slow 파일이 있는 동안 표준 입력을 받는 cat은 앞 1000바이트만 쓰고 기다린다. skipFirst면 첫 번째(사본 뜨기)는 그대로 */
function slowCat(box: string, skipFirst = false): string {
  const bin = join(box, 'bin')
  mkdirSync(bin, { recursive: true })
  const flag = join(box, 'slow')
  writeFileSync(join(bin, 'cat'), `#!/bin/sh\n[ $# -gt 0 ] && exec /bin/cat "$@"\n${skipFirst ? `/bin/mkdir "${flag}.first" 2>/dev/null && exec /bin/cat\n` : ''}if [ -e "${flag}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; while [ -e "${flag}" ] || [ -e "${flag}.hold" ]; do /bin/sleep 0.05; done; fi\nexec /bin/cat "$@"\n`)
  chmodSync(join(bin, 'cat'), 0o755)
  return flag
}

test('덮어쓰기의 답을 잃고 끊기면, 앞의 글이 끝나기 전에는 같은 파일을 다시 덮지 않는다', { skip: skipBoxed, timeout: 60_000 }, async (t) => {
  const s = await boxed(t, { resumeMin: MB, retryMs: [60_000], idleMs: () => 60_000, replaceWait: { pollMs: 100, maxMs: 1000 } }, { bin: true, slow: { delayMs: 100 } })
  const flag = slowCat(s.server.box)
  const folder = s.at('d')
  mkdirSync(folder)
  const target = join(folder, 'conf')
  writeFileSync(target, 'O'.repeat(5000))
  writeFileSync(flag, '')
  const local = join(s.into, 'conf')
  const upload = async (text: string): Promise<void> => {
    writeFileSync(local, text.repeat(5000))
    const look = ok(await s.transfers.lookUpload(s.id, folder, [local]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map((one) => ({ key: one.key, do: 'overwrite' as const }))))
  }
  const last = () => s.transfers.list().at(-1)!
  const settled = () => until(() => !['waiting', 'running'].includes(last().state), `정해짐(${last().state})`, 20_000)

  await upload('A')
  await until(() => last().finishing === true, '덮는 중')
  // 답을 늦춰서, 서버에서 글이 도는 것이 보일 때 실행을 받았다는 답은 아직 오는 중이게 한다
  s.proxy!.lag(1500)
  await until(() => readFileSync(target).length === 1000, '앞의 글이 도는 중', 20_000)
  s.proxy!.mute(true)
  await wait(100)
  s.proxy!.cut()
  s.proxy!.mute(false)
  s.proxy!.lag(0)
  await settled()

  // 앞의 글만 붙들어 두고 고친 파일을 새로 올린다
  writeFileSync(`${flag}.hold`, '')
  rmSync(flag)
  await upload('B')
  await settled()
  assert.notEqual(last().state, 'done')
  rmSync(`${flag}.hold`)
  await until(() => readFileSync(target, 'utf8') === 'A'.repeat(5000), '앞의 글이 끝남')
})

test('편집기 저장의 답을 잃고 끊기면, 끝을 모른다고 하고 임시 파일과 사본을 남긴다', { skip: skipBoxed, timeout: 60_000 }, async (t) => {
  const server = await boxedSshd(t, { bin: true })
  const proxy = await slowProxy(t, server.port, { delayMs: 100 })
  const flag = slowCat(server.box, true)
  const target = join(server.box, 'conf')
  writeFileSync(target, 'O'.repeat(5000))
  const made = await filesAt(t, proxy.port, { knownHosts: `[127.0.0.1]:${proxy.port} ${server.host.line}\n` }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const file = ok(await made.files.read(made.saved.id, target))
  writeFileSync(flag, '')
  proxy.lag(1500)
  const saving = made.files.save(made.saved.id, target, file.ticket, 'A'.repeat(5000))
  await until(() => readFileSync(target).length === 1000, '덮는 중', 40_000)
  proxy.mute(true)
  await wait(100)
  proxy.cut()
  proxy.mute(false)
  assert.equal(code(await saving), 'unknown')
  rmSync(flag)
})
