// 지문을 물을 때, 그 지문을 이미 신뢰한 서버가 있으면 이름을 알려준다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameKeyNote } from '../../../src/renderer/src/features/check/sameKey'
import ssh2 from 'ssh2'
import { HOST, OTHER, server, setup, until, WIN } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'

test('저장한 서버와 같은 키면 저장한 이름을 싣는다. 묻는 것은 그대로', async (t) => {
  const first = await server(t)
  const second = await server(t)
  const stranger = await server(t, {}, OTHER)
  const s = setup(t, [first.port])
  const saved = await s.save(s.draft(first.port, { name: '테스트서버', password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await until(() => Boolean(s.data.servers.get(saved.id)?.hostKey), '지문 저장')
  const asked = async (port: number) => {
    const id = s.start(s.draft(port, { name: 'x' }))
    const of = () => s.events.findLast((c) => c.id === id && c.result === 'needs-trust')
    await until(() => Boolean(of()), '지문 묻기')
    return of()!
  }
  const same = await asked(second.port)
  assert.deepEqual([same.sameKey, same.result, same.steps[3]!.state], [['테스트서버'], 'needs-trust', 'waiting'])
  assert.equal((await asked(stranger.port)).sameKey, undefined)
})

test('키의 주인임을 증명하지 못한 서버에는 지문도 같은 키도 묻지 않고, 물을 때도 로그인은 시작하지 않는다', async (t) => {
  const real = await server(t)
  const shown = (ssh2.utils.parseKey(HOST.private) as ssh2.ParsedKey).getPublicSSH()
  // 내미는 공개 키는 저장한 서버의 것, 서명은 제 키로
  const liar = await server(t, {
    onConnection: (connection) => {
      connection.on('error', () => {})
      const keys = (connection as unknown as { _protocol: { _hostKeys: Record<string, any> } })._protocol._hostKeys
      for (const [name, entry] of Object.entries(keys)) {
        const mine = entry.privateKey ?? entry
        const lie = Object.assign(Object.create(mine), { getPublicSSH: () => shown })
        keys[name] = entry.privateKey ? { ...entry, privateKey: lie, publicKey: lie } : lie
      }
    }
  }, OTHER)
  const honest = await server(t)
  const s = setup(t, [real.port])
  const saved = await s.save(s.draft(real.port, { name: '테스트서버', password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await until(() => Boolean(s.data.servers.get(saved.id)?.hostKey), '지문 저장')

  const id = s.start(s.draft(liar.port, { name: 'x', password: PASSWORD }))
  await until(() => s.events.some((c) => c.id === id && c.result !== 'running'), '결과')
  const end = s.events.findLast((c) => c.id === id)!
  assert.deepEqual([end.result, end.sameKey, end.hostKey, end.steps[2]!.detail], ['failed', undefined, undefined, '서버가 이 키의 주인인지 확인되지 않아 연결을 막았어요'])
  assert.equal(s.events.some((c) => c.id === id && c.result === 'needs-trust'), false)
  assert.equal(liar.attempts.length, 0)

  const asked = s.start(s.draft(honest.port, { name: 'y', password: PASSWORD }))
  await until(() => s.events.some((c) => c.id === asked && c.result === 'needs-trust'), '지문 묻기')
  await until(() => honest.sockets.size === 0, '묻는 동안 끊음')
  assert.equal(honest.attempts.length, 0)
  s.checks.trust(WIN, asked)
  await s.checkDone(asked)
})

test('한 줄: 첫 이름, 여러 대면 외 N대. 조사는 이름에 맞춘다', () => {
  for (const [names, line] of [
    [['테스트서버'], '테스트서버와 같은 키예요. 같은 서버일 수 있어요'],
    [['집 맥미니', 'b', 'c'], '집 맥미니 외 2대와 같은 키예요. 같은 서버일 수 있어요'],
    [['운영서버 본점'], '운영서버 본점과 같은 키예요. 같은 서버일 수 있어요'],
    [['mac-mini'], 'mac-mini와 같은 키예요. 같은 서버일 수 있어요'],
    [['bastion'], 'bastion과 같은 키예요. 같은 서버일 수 있어요'],
    [['oci-a1'], 'oci-a1과 같은 키예요. 같은 서버일 수 있어요'],
    [['oci-a2'], 'oci-a2와 같은 키예요. 같은 서버일 수 있어요']
  ] as const) assert.equal(sameKeyNote([...names]), line)
})
