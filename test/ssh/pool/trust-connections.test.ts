// 새 지문을 믿으면 옛 지문의 서버에 맺은 연결을 닫는다. 처음 믿은 것이 그 연결의 지문이면 그대로 둔다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Server } from '../../../src/shared/models/server'
import type { VerifiedConnection } from '../../../src/main/ssh/connection/client'
import { createFileLinks } from '../../../src/main/ssh/files/links'
import { createLinks } from '../../../src/main/ssh/terminal/links'
import { HOST, OTHER, server, setup, until } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'

const base: Server = { id: 'a', name: 'a', groupId: 'g', order: 0, host: '127.0.0.1', port: 22, user: 'u', auth: { kind: 'agent' }, source: 'manual', viaTailscale: false }
const trusting = (fingerprint: string): Server => ({ ...base, hostKey: { type: 'ED25519', fingerprint, trustedAt: 1 } })

function fake(fingerprint: string) {
  const state = { closed: false }
  const channel = { on: () => channel, once: () => channel, removeListener: () => channel, end: () => {}, close: () => {}, destroy: () => {} }
  const connection = {
    fingerprint: () => fingerprint,
    onClose: () => {},
    close: () => void (state.closed = true),
    probe: () => {},
    sftp: async () => channel
  } as unknown as VerifiedConnection
  return { state, connection, channel }
}

test('파일 연결: 처음 믿은 것은 두고, 지문이 바뀌면 닫는다', async (t) => {
  const made: ReturnType<typeof fake>[] = []
  const links = createFileLinks({
    connect: async () => {
      made.push(fake(made.length ? 'SHA256:new' : 'SHA256:old'))
      return { ok: true, connection: made.at(-1)!.connection }
    },
    idleMs: () => 60_000,
    openMs: 1000,
    requestMs: 1000,
    probeMs: 1000
  })
  t.after(() => links.closeAll())
  const use = (now: Server): Promise<void> => links.use(now, async () => {})
  await use(base)
  links.serversChanged(() => trusting('SHA256:old'))
  await use(trusting('SHA256:old'))
  assert.deepEqual([made.length, made[0]!.state.closed, links.isOpen(trusting('SHA256:old'))], [1, false, true])
  assert.equal(links.isOpen(trusting('SHA256:new')), false)
  // 알림 없이 쓰려고 해도 옛 연결은 쓰지 않는다
  await use(trusting('SHA256:new'))
  assert.deepEqual([made.length, made[0]!.state.closed, made[1]!.state.closed], [2, true, false])
  links.serversChanged(() => trusting('SHA256:third'))
  assert.deepEqual([made[1]!.state.closed, links.count()], [true, 0])
})

test('터미널 연결: 지문이 바뀌면 셸까지 끊긴 것으로 알린다', async () => {
  const first = fake('SHA256:old')
  const lost: unknown[] = []
  const links = createLinks({ connect: async () => ({ ok: true, connection: first.connection }), lost: (link) => lost.push(link) })
  links.enter('a')
  const opened = await links.open(base, async () => first.channel as never)
  assert.ok(opened.ok)
  links.distrust(trusting('SHA256:old'))
  assert.deepEqual([first.state.closed, lost.length, links.count('a')], [false, 0, 1])
  links.distrust(trusting('SHA256:new'))
  assert.deepEqual([first.state.closed, lost, links.count('a')], [true, [opened.link], 0])
})

test('조회 연결: 지문을 통과한 곳에서 새 지문을 믿으면 닫고, 서버 목록이 바뀐 것을 알린다', async (t) => {
  const ssh = await server(t)
  let told = 0
  const s = setup(t, [ssh.port], { listChanged: () => told++ })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }, { kind: 'password', saved: true }))
  s.pool.saved(saved.id, undefined)
  await s.is(saved.id, 'connected')
  await until(() => s.data.servers.get(saved.id)?.hostKey?.fingerprint === HOST.fingerprint, '처음 믿음')
  s.pool.serversChanged()
  assert.deepEqual([s.status(saved.id)?.kind, ssh.logins()], ['connected', 1])
  const before = told
  s.pool.hostKeyPassed(saved.id, { type: 'ED25519', fingerprint: OTHER.fingerprint }, s.data.servers.get(saved.id)!)
  await s.is(saved.id, 'key-changed')
  assert.ok(told > before)
  await until(() => ssh.sockets.size === 0, '옛 연결이 닫힘')
})
