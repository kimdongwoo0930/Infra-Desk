// terminal.json: 설치 난수와 끝내지 못한 tmux 세션
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { newSessionName, PC_ID } from '../../src/main/commands/terminal/tmux'
import type { Problem } from '../../src/main/store/jsonDoc'
import { createTerminalData } from '../../src/main/store/terminalData'
import { tempDir } from '../helpers/temp'

const open = (dir: string) => createTerminalData(dir, (_: Problem) => {})
const file = (dir: string) => JSON.parse(readFileSync(join(dir, 'terminal.json'), 'utf8'))

test('설치 난수는 처음 쓸 때 한 번 만들고 다시 켜도 같다', async () => {
  const dir = tempDir()
  const data = open(dir)
  assert.equal(existsSync(join(dir, 'terminal.json')), false)
  const pc = data.pcId()
  assert.match(pc, PC_ID)
  assert.equal(data.pcId(), pc)
  await data.idle()
  assert.equal(file(dir).version, 1)
  assert.equal(open(dir).pcId(), pc)
})

test('끝내지 못한 세션을 서버마다 적고, 끝낸 것과 지운 서버의 것은 지운다', async () => {
  const dir = tempDir()
  const data = open(dir)
  const [a, b, c] = [newSessionName(), newSessionName(), newSessionName()]
  await data.addPendingEnd('one', a)
  await data.addPendingEnd('one', a)
  await data.addPendingEnd('one', b)
  await data.addPendingEnd('two', c)
  assert.deepEqual(open(dir).pendingEnds('one'), [a, b])
  await data.donePendingEnds('one', [a])
  assert.deepEqual(data.pendingEnds('one'), [b])
  await data.keepServers(['one'])
  assert.deepEqual(open(dir).pendingEnds('two'), [])
  await data.donePendingEnds('one', [b])
  assert.deepEqual(file(dir).servers, {})
})

test('파일에 적힌 이름이 모양에 안 맞으면 버린다 (명령에 들어간다)', () => {
  const dir = tempDir()
  const good = newSessionName()
  writeFileSync(join(dir, 'terminal.json'), JSON.stringify({ version: 1, pc: '', servers: { one: { end: [good, 'x; reboot', 5] } } }))
  assert.deepEqual(open(dir).pendingEnds('one'), [good])
})

test('세션을 만든 서버를 적어 두고, 남은 것이 없으면 지운다', async () => {
  const dir = tempDir()
  const data = open(dir)
  const session = newSessionName()
  await data.markMade('one')
  await data.addPendingEnd('one', session)
  assert.equal(open(dir).made('one'), true)
  await data.donePendingEnds('one', [session])
  assert.equal(open(dir).made('one'), true)
  await data.addPendingEnd('one', session)
  await data.clearMade('one')
  assert.deepEqual([open(dir).made('one'), open(dir).pendingEnds('one')], [false, [session]])
  await data.donePendingEnds('one', [session])
  assert.deepEqual(file(dir).servers, {})
})
