import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cksum, cksumInPieces } from '../../src/main/ssh/files/cksum'

test('나눠 셈해도 값이 같고, 사이에 다른 일이 돈다', async () => {
  const bytes = Buffer.from(Array.from({ length: 10_000 }, (_, i) => (i * 7) % 251))
  for (const piece of [1, 7, 1000, 10_000, 1 << 20]) assert.equal(await cksumInPieces(bytes, piece), cksum(bytes), String(piece))
  assert.equal(await cksumInPieces(Buffer.alloc(0)), cksum(Buffer.alloc(0)))
  let ran = false
  setImmediate(() => (ran = true))
  await cksumInPieces(bytes, 100)
  assert.ok(ran)
})
