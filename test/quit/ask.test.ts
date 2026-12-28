// 무엇이 끄기를 붙드는지와, 화면에 물을 수 없을 때의 OS 창
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askSilent, askWindowless, blocksAppQuit, busyFor, createWindowless, type OsQuestion } from '../../src/main/quit/ask'
import type { Work } from '../../src/main/quit/drain'
import type { Transfer } from '../../src/shared/models/transfer'

const line = (state: Transfer['state'], more: Partial<Transfer> = {}): Transfer => ({ id: 1, serverId: 's', direction: 'upload', name: 'f', isFolder: false, files: 1, filesDone: 0, bytes: 10, bytesDone: 0, state, ...more })
const work = (lines: Transfer[] = [], copies = 0, removes = 0): Work => ({ lines, copies, removes })

function windows(...picks: number[]) {
  const asked: OsQuestion[] = []
  return { asked, show: async (question: OsQuestion) => (asked.push(question), picks[asked.length - 1] ?? 0) }
}

test('옮기는 줄과 저절로 이어질 멈춤만 붙든다', () => {
  for (const [state, holds] of [[line('running'), true], [line('waiting'), true], [line('scanning'), true], [line('paused', { auto: true }), true], [line('paused'), false], [line('asking'), false], [line('stopped'), false], [line('done'), false]] as const) {
    assert.equal(busyFor('quit', 'mac', work([state])), holds, `${state.state} ${state.auto}`)
  }
})

test('맥에서 창을 닫는 것은 묻지 않고, 로그아웃은 전송 때문에 막지 않는다', () => {
  const moving = work([line('running')])
  assert.equal(busyFor('close', 'mac', moving), false)
  assert.equal(busyFor('close', 'windows', moving), true)
  assert.equal(busyFor('logout', 'windows', moving), false)
  assert.equal(busyFor('logout', 'windows', work([], 1)), true)
})

test('전송이면 [취소] [멈추고 끄기]로 묻고, 복사·삭제가 같이 돌면 덧붙인다', async () => {
  const { asked, show } = windows(1)
  const lines = [line('running'), line('paused', { auto: true }), line('running', { direction: 'download' }), line('asking')]
  assert.equal(await askSilent(show, 'quit', [], () => work(lines, 1), 'mac'), true)
  assert.deepEqual(asked.map(({ message, detail, buttons }) => [message, detail, buttons]), [
    ['전송이 아직 끝나지 않았어요', '업로드 2개와 다운로드 1개가 남았어요. 멈추고 꺼도 다음에 이어서 할 수 있어요. 복사하는 중이에요. 끄면 멈춰요', ['취소', '멈추고 끄기']]
  ])
})

test('저장 안 한 파일을 먼저 묻는다. 취소하면 전송은 묻지 않는다', async () => {
  const first = windows(0)
  assert.equal(await askSilent(first.show, 'quit', ['a.txt'], () => work([line('running')]), 'mac'), false)
  assert.equal(first.asked.length, 1)
  const both = windows(1, 0)
  assert.equal(await askSilent(both.show, 'quit', ['a.txt'], () => work([line('running')]), 'mac'), false)
  assert.deepEqual(both.asked.map(({ message }) => message), ['저장 안 한 파일이 있어요', '전송이 아직 끝나지 않았어요'])
  const only = windows(1)
  assert.equal(await askSilent(only.show, 'quit', ['a.txt'], () => work(), 'mac'), true)
  assert.equal(only.asked.length, 1)
})

test('복사·삭제만 돌면 지금까지의 창', async () => {
  const { asked, show } = windows(0)
  assert.equal(await askSilent(show, 'quit', [], () => work([], 0, 1), 'mac'), false)
  assert.deepEqual([asked[0]!.message, asked[0]!.detail, asked[0]!.buttons], ['삭제하는 중이에요', '삭제하는 중이에요. 꺼도 서버에서는 지우던 폴더를 끝까지 지워요', ['취소', '끄기']])
})

test('창이 없으면 세 갈래로 묻는다', async () => {
  for (const [pick, expected] of [[0, 'cancel'], [1, 'stop'], [2, 'wait']] as const) {
    assert.equal(await askWindowless(windows(pick).show, work([line('running')])), expected)
  }
})

test('창이 없어도 복사·삭제만 돌면 묻는다', async () => {
  const { asked, show } = windows(1)
  assert.equal(await askWindowless(show, work([], 1, 1)), 'stop')
  assert.deepEqual([asked[0]!.message, asked[0]!.buttons], ['삭제하는 중이에요', ['취소', '끄기']])
  assert.match(asked[0]!.detail, /복사하는 중이에요.*삭제하는 중이에요/)
  const gate = createWindowless(windows(0).show, () => work([], 1), { waiting: () => false, mark: () => {}, start: () => {} }, () => {})
  assert.equal(gate.blocks(), true)
})

test('창이 없을 때: 옮기는 것이 있으면 한 번만 묻고, 정리를 시작한 뒤와 [멈추고 끄기] 뒤에는 묻지 않는다', async () => {
  const lines = work([line('running')])
  let quit = 0
  let started = 0
  const make = (...picks: number[]) => {
    const { asked, show } = windows(...picks)
    return { asked, gate: createWindowless(show, () => lines, { waiting: () => false, mark: () => {}, start: () => void started++ }, () => void quit++) }
  }
  const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  const stop = make(1)
  assert.deepEqual([stop.gate.blocks(), stop.gate.blocks()], [true, true])
  await tick()
  assert.deepEqual([stop.asked.length, quit, stop.gate.blocks()], [1, 1, false])

  const wait = make(2)
  wait.gate.blocks()
  await tick()
  assert.deepEqual([started, quit], [1, 1])

  // 창의 물음에서 [멈추고 끄기]를 골라 끄는 중이다. 정리 뒤에 다시 끌 때 창은 이미 없다
  const leaving = make()
  leaving.gate.leaving()
  assert.deepEqual([leaving.gate.blocks(), leaving.asked.length], [false, 0])
})

test('창이 있으면 화면에 묻고, 창 없이 묻는 것은 맥뿐이다', () => {
  for (const [count, os, expected] of [[1, 'mac', ['unsaved']], [1, 'windows', ['unsaved']], [0, 'mac', ['windowless']], [0, 'windows', []], [0, 'linux', []]] as const) {
    const asked: string[] = []
    const blocked = blocksAppQuit(Array(count).fill(1), os, () => (asked.push('unsaved'), true), () => (asked.push('windowless'), true))
    assert.deepEqual([asked, blocked], [expected, expected.length > 0], `${count} ${os}`)
  }
})
