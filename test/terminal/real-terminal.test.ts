// 화면 쪽의 통로: 번호를 언제 다시 쓰고 언제 버리는지. 가짜 bridge
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { realTerminal } from '../../src/renderer/src/api/realTerminal'
import type { TerminalBridge } from '../../src/shared/bridge/bridge'
import type { TerminalEvent, TerminalMode, TerminalSink, TerminalStart } from '../../src/shared/models/terminal'

function fake() {
  const calls: string[] = []
  let made = 0
  let emit: (event: TerminalEvent) => void = () => {}
  const next: { mode?: TerminalMode; result?: TerminalStart } = {}
  const bridge: TerminalBridge = {
    async create(_server, _cols, _rows, from) {
      calls.push(`create${from?.key ? ` ${from.key}` : ''}${from?.restored ? ' restored' : ''}`)
      return { id: `t${++made}`, user: 'u', host: 'h' }
    },
    async start(id) {
      calls.push(`start ${id}`)
      if (next.result) return next.result
      emit({ id, type: 'mode', mode: next.mode! })
      return { ok: true, mode: next.mode! }
    },
    write: async () => true,
    resize: async () => {},
    clear: async () => {},
    install: async () => true,
    ack: async () => {},
    close: async (id) => void calls.push(`close ${id}`),
    forget: async (_server, tab) => void calls.push(`forget ${tab}`),
    onEvent: (cb) => ((emit = cb), () => {})
  }
  const support = realTerminal(bridge, { list: async () => [], end: async () => true, onChanged: () => () => {} })
  const seen: string[] = []
  const sink: TerminalSink = { data: () => seen.push('data'), end: (end) => seen.push(end.reason), mode: (mode) => seen.push(mode.kind) }
  const size = { cols: 80, rows: 24 }
  return { calls, next, support, sink, size, seen, emit: (event: TerminalEvent) => emit(event) }
}

const lost = (id: string): TerminalEvent => ({ id, type: 'end', reason: 'lost', at: 1 })

test('tmux 탭은 끊긴 뒤에도, 다시 열지 못한 뒤에도 같은 번호로 연다. ×에만 닫는다', async () => {
  const { calls, next, support, sink, size, seen, emit } = fake()
  next.mode = { kind: 'tmux', resumed: false }
  const channel = support.open('s', { tab: 1 })
  await channel.open(size, sink)
  await channel.open(size, sink)
  emit(lost('t1'))
  next.result = { ok: false, reason: 'refused' }
  await channel.open(size, sink)
  next.result = undefined
  await channel.open(size, sink)
  assert.deepEqual(calls, ['create', 'start t1', 'start t1', 'start t1'])
  assert.deepEqual(seen, ['tmux', 'lost', 'tmux'])
  channel.close()
  assert.equal(calls.at(-1), 'close t1')
})

test('일반 셸은 다시 열 때 앞 번호를 버리고 새 번호를 받는다', async () => {
  const { calls, next, support, sink, size, emit } = fake()
  next.mode = { kind: 'shell', why: 'missing' }
  const channel = support.open('s', { tab: 1 })
  await channel.open(size, sink)
  emit(lost('t1'))
  assert.deepEqual(calls, ['create', 'start t1'])
  await channel.open(size, sink)
  assert.deepEqual(calls.slice(2), ['close t1', 'create', 'start t2'])
  // 열지 못한 번호는 main이 버렸다
  emit(lost('t2'))
  next.result = { ok: false, reason: 'connect' }
  await channel.open(size, sink)
  next.result = undefined
  await channel.open(size, sink)
  assert.deepEqual(calls.slice(5), ['close t2', 'create', 'start t3', 'create', 'start t4'])
})

test('남아 있던 터미널을 여는 탭은 처음부터 번호를 지킨다', async () => {
  const { calls, next, support, sink, size } = fake()
  next.result = { ok: false, reason: 'connect' }
  const channel = support.open('s', { tab: 1, key: 'key1' }, true)
  await channel.open(size, sink)
  await channel.open(size, sink)
  assert.deepEqual(calls, ['create key1', 'start t1', 'start t1'])
})

test('되살린 탭: tmux는 실패해도 번호를 지키고, 일반 셸은 main이 버린 번호를 다시 쓰지 않는다', async () => {
  const { calls, next, support, sink, size } = fake()
  next.result = { ok: false, reason: 'connect' }
  const tmux = support.open('s', { tab: 1, restored: true }, true)
  await tmux.open(size, sink)
  await tmux.open(size, sink)
  assert.deepEqual(calls.splice(0), ['create restored', 'start t1', 'start t1'])
  const plain = support.open('s', { tab: 2, restored: true })
  await plain.open(size, sink)
  await plain.open(size, sink)
  assert.deepEqual(calls, ['create restored', 'start t2', 'create restored', 'start t3'])
})

test('번호를 받기 전에 닫고 같은 번호로 새로 열면, 앞의 것은 새 탭이 시작하기 전에 닫는다', async () => {
  const { calls, next, support, sink, size } = fake()
  next.mode = { kind: 'tmux', resumed: false }
  const old = support.open('s', { tab: 1 })
  const first = old.open(size, sink)
  old.close()
  const second = support.open('s', { tab: 1 }).open(size, sink)
  assert.deepEqual(await first, { ok: false, reason: 'cancelled' })
  assert.ok((await second).ok)
  assert.deepEqual(calls, ['create', 'create', 'close t1', 'start t2'])
})
