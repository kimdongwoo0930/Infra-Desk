// 지문을 물을 때, 그 지문을 이미 신뢰한 서버가 있으면 이름을 알려준다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameKeyNote } from '../../../src/renderer/src/features/check/sameKey'
import { OTHER, server, setup, until } from '../../helpers/pool'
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
