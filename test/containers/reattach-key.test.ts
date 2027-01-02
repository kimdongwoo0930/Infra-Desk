// 다시 붙을 때 같은 서버인지: 지문이 적히기 전에 시작한 일은 이어 붙고, 지문이 다르면 버린다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDetached, type Collector, type Job } from '../../src/main/containers/detached'
import type { ComposeRunning, Place } from '../../src/main/containers/reader'
import { boundTo, sameServerKey } from '../../src/main/ssh/files/bound'
import type { Server } from '../../src/shared/models/server'

const key = (fingerprint?: string, host = 'h'): string => JSON.stringify(boundTo({ host, port: 22, user: 'u', ...(fingerprint && { hostKey: { fingerprint } }) } as Server))

test('적던 때에 지문이 없었으면 주소와 사용자만, 있었으면 지문까지', () => {
  assert.ok(sameServerKey(key(), key('SHA256:a')))
  assert.ok(sameServerKey(key('SHA256:a'), key('SHA256:a')))
  assert.ok(!sameServerKey(key('SHA256:a'), key('SHA256:b')))
  assert.ok(!sameServerKey(key('SHA256:a'), key()))
  assert.ok(!sameServerKey(key(), key('SHA256:a', 'other')))
  assert.ok(!sameServerKey(key(), undefined))
})

for (const [name, then, now, kept] of [
  ['지문 없이 시작한 일은 지문이 적힌 뒤에도 이어 붙는다', key(), key('SHA256:a'), true],
  ['지문이 다르면 버린다', key('SHA256:a'), key('SHA256:b'), false]
] as const) {
  test(name, async () => {
    let attached = 0
    let finished = 0
    const detached = createDetached({
      watch: () => ({
        serverKey: () => now,
        compose: () => ({ attach: async () => (attached++, { state: 'started', done: new Promise(() => {}), place: () => undefined }) }) as never
      })
    })
    const job: Job = { serverId: 'a', server: then, into: { lines: [], dropped: 0 }, changed: () => {}, lost: () => {}, finish: () => finished++ }
    const running = { done: Promise.resolve(undefined), place: () => ({ dir: '/tmp/infradesk-pull.abcd', root: false }) as Place } as unknown as ComposeRunning
    detached.follow('k', job, running, { end: () => {} } as Collector)
    await new Promise((done) => setImmediate(done))
    detached.sync()
    await new Promise((done) => setImmediate(done))
    assert.equal(attached > 0, kept)
    assert.equal(finished, kept ? 0 : 1)
  })
}
