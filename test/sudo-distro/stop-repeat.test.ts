// 맥 러너에서 훑는 글의 자식이 한 번 뜨지 않았다. 같은 글을 여러 번 돌려 다시 나면 까닭을 남긴다.
// STOP_REPEAT=초(60까지)를 줄 때만 돈다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { stopShell } from '../helpers/stop-shell'

const seconds = Math.min(Number(process.env['STOP_REPEAT'] ?? 0) || 0, 60)

test('멈출 수 있는 글을 6개씩 나란히 여러 번 돌려도 자식이 1초 안에 뜬다', { skip: process.platform === 'win32' || seconds <= 0 }, async (t) => {
  // 옆에서 다른 시험이 도는 것처럼: 프로세스를 띄우고 끝내기를 되풀이한다. 러너에서만
  const busy =
    process.env['GITHUB_ACTIONS'] === 'true'
      ? [0, 1].map(() => spawn('/bin/sh', ['-c', 'while :; do /bin/ls /usr/bin >/dev/null; done'], { stdio: 'ignore' }))
      : []
  const took: number[] = []
  let failed: Error | undefined
  const until = performance.now() + seconds * 1000
  try {
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (!failed && performance.now() < until) await stopShell(1000).then((ms) => took.push(ms), (error: Error) => (failed = error))
      })
    )
  } finally {
    for (const one of busy) one.kill('SIGKILL')
  }
  took.sort((a, b) => a - b)
  t.diagnostic(`${took.length}번, 뜨기까지 가운데 ${Math.round(took[took.length >> 1] ?? 0)}ms · 가장 늦은 것 ${Math.round(took.at(-1) ?? 0)}ms`)
  if (failed) assert.fail(failed.message)
})
