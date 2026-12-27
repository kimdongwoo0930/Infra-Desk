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
    async create(_server, _cols, _rows, key) {
      calls.push(`create${key ? ` ${key}` : ''}`)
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
    ack: async () => {},
    close: async (id) => void calls.push(`close ${id}`),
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
  const channel = support.open('s')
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
  const channel = support.open('s')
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
  const channel = support.open('s', 'key1')
  await channel.open(size, sink)
  await channel.open(size, sink)
  assert.deepEqual(calls, ['create key1', 'start t1', 'start t1'])
})
