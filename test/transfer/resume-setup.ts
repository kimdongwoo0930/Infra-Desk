// 끊었다 이어 하는 시험들이 같이 쓰는 것
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'
import { boxed } from './setup'
import { stops } from './stuck'

export const skip = process.platform === 'win32'
export const MB = 1024 * 1024
export const SIZE = 12 * MB
export const options = { resumeMin: MB, resumeTail: 64 * 1024, idleMs: () => 60_000 }
export const slow = { rate: 12 * MB, downRate: 12 * MB }
export const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
export const HALF = SIZE / 2

export type Boxed = Awaited<ReturnType<typeof boxed>>
export const line = (s: Boxed) => s.transfers.list()[0]!
export const all = (dir: string): string[] => namesUnder(dir).sort()

export async function cutAt(s: Boxed, bytes: number): Promise<void> {
  await until(() => line(s).bytesDone >= bytes, '어느 만큼 옮김', 20_000)
  s.proxy!.cut()
  await stops(() => line(s).state === 'paused', '멈춤')
}

/**
 * 이어 하게 한 것이 끝날 때까지. 멈춘 바로 뒤에 누르면 앞의 파일이 정리될 때까지 잠깐 '멈춤'으로 남아서,
 * settled()는 그 틈에 돌아온다. 정말 다시 멈춘 것은 시간이 지나면 그때의 상태와 글로 실패한다
 */
export async function resumed(s: Boxed, ms = 20_000): Promise<void> {
  await until(() => !['waiting', 'running', 'paused'].includes(line(s).state), '이어 한 것이 끝남', ms).catch(() => assert.fail(`이어 한 것이 끝나지 않았어요: ${line(s).state} ${line(s).message ?? ''}`))
}

/** 눌러서 이어 하고, 그동안 양쪽으로 건넌 양 */
export async function again(s: Boxed, answer?: 'source' | 'target') {
  const before = { ...s.proxy!.moved }
  s.transfers.resume(line(s).id, answer)
  await resumed(s)
  return { up: s.proxy!.moved.up - before.up, down: s.proxy!.moved.down - before.down }
}

/** 받다가 반에서 끊는다. part는 이 PC의 임시 파일 */
export async function halfDownload(t: TestContext, extra: Parameters<typeof boxed>[2] = {}) {
  const s = await boxed(t, options, { slow, ...extra })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  utimesSync(s.at('big'), 1_700_000_000, 1_700_000_000)
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await cutAt(s, HALF)
  const part = (): string => join(s.into, s.files().find((name) => name.endsWith('.part'))!)
  return { s, part }
}

/** 올리다가 반에서 끊는다 */
export async function halfUpload(t: TestContext, overwrite = false, extra: Parameters<typeof boxed>[2] = {}) {
  const s = await boxed(t, options, { slow, ...extra })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(SIZE))
  utimesSync(local, 1_700_000_000, 1_700_000_000)
  const dest = join(s.server.box, 'dest')
  mkdirSync(dest)
  if (overwrite) writeFileSync(join(dest, 'big'), 'old')
  const look = ok(await s.transfers.lookUpload(s.id, dest, [local]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  await cutAt(s, HALF)
  const temp = (): string => join(dest, all(dest).find((name) => /infradesk-[0-9a-f]{24}$/.test(name) && statSync(join(dest, name)).isFile())!)
  return { s, local, dest, temp }
}

/** slow가 있는 동안의 cat은 앞을 쓰고 쉰 뒤 code로 끝나거나 마저 쓴다 */
export async function cutOverwrite(t: TestContext, seconds: number, then: string) {
  const s = await boxed(t, options, { bin: true, slow: {} })
  const flag = join(s.server.box, 'flag')
  mkdirSync(join(s.server.box, 'bin'), { recursive: true })
  writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${flag}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; /bin/rm "${flag}"; /bin/sleep ${seconds}; ${then} fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  const local = join(tempDir(), 'conf')
  writeFileSync(local, 'A'.repeat(5000))
  writeFileSync(s.at('conf'), 'old')
  writeFileSync(flag, '')
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => line(s).finishing === true && statSync(s.at('conf')).size === 1000, '덮어쓰는 중')
  s.proxy!.cut()
  await stops(() => line(s).state === 'paused', '멈춤')
  return { s, local }
}
