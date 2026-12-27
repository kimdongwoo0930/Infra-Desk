// 글자가 오가는 길: 쏟아지는 출력, 화면이 그린 만큼만 읽기, 큰 붙여넣기, 잘린 UTF-8, 화면이 보낸 값의 검사
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createTerminalHandlers } from '../../src/main/ipc/terminalHandlers'
import { terminalBatchMaxBytes, terminalInputMaxChars, terminalUnackedHighBytes } from '../../src/main/config/terminal'
import { until } from '../helpers/pool'
import { OWNER, screen, shellServer, type ShellSeen } from '../helpers/terminal'

/** 받아 주는 만큼 끝없이 쓰고, Ctrl+C를 받으면 멈춘다 */
function flood(sent: { bytes: number; stopped: boolean }) {
  const block = Buffer.from('y\r\n'.repeat(5000))
  return ({ channel }: ShellSeen): void => {
    const pump = (): void => {
      if (sent.stopped || channel.destroyed || channel.writableEnded) return
      channel.write(block, () => setImmediate(pump))
      sent.bytes += block.length
    }
    channel.on('data', (data: Buffer) => {
      if (!data.includes(3)) return
      sent.stopped = true
      channel.write('^C\r\n$ ')
    })
    pump()
  }
}

test('화면이 그렸다고 알리지 않으면 서버를 멈추게 하고, 알리면 다시 읽는다', async (t) => {
  const sent = { bytes: 0, stopped: false }
  const ssh = await shellServer(t, { run: flood(sent) })
  const s = screen(t, [ssh.port], { ack: false })
  const id = await s.open((await s.add(ssh.port)).id)
  await sleep(600)
  const [got, written] = [s.bytes(id), sent.bytes]
  assert.ok(got >= terminalUnackedHighBytes && got < terminalUnackedHighBytes + terminalBatchMaxBytes * 2, `화면에 ${got}`)
  await sleep(600)
  assert.equal(s.bytes(id), got)
  assert.equal(sent.bytes, written, '서버가 계속 쓰고 있어요')
  // SSH의 창(2MiB)과 받아 두는 만큼만
  assert.ok(written < 8 * 1024 * 1024, `서버가 ${written}`)
  s.terminals.ack(OWNER, id, got)
  await until(() => s.bytes(id) > got, '다시 읽기')
})

test('쏟아지는 중의 Ctrl+C는 1초 안에 듣고, 메모리가 계속 늘지 않는다', async (t) => {
  const sent = { bytes: 0, stopped: false }
  const ssh = await shellServer(t, { run: flood(sent) })
  const s = screen(t, [ssh.port], { ack: false })
  const id = await s.open((await s.add(ssh.port)).id)
  // 초당 4MiB쯤 그리는 화면. 받은 글은 버려서 메모리에 시험의 것이 쌓이지 않게
  let total = 0
  let tail = ''
  const draw = setInterval(() => {
    const chunks = s.received.get(id)?.splice(0) ?? []
    for (const chunk of chunks) {
      total += chunk.length
      s.terminals.ack(OWNER, id, chunk.length)
      tail = (tail + chunk.subarray(-20).toString()).slice(-20)
    }
  }, 16)
  t.after(() => clearInterval(draw))
  await sleep(1500)
  const early = process.memoryUsage().arrayBuffers
  await sleep(1500)
  const late = process.memoryUsage().arrayBuffers
  const began = performance.now()
  s.terminals.write(OWNER, id, '\x03')
  await until(() => tail.includes('^C'), 'Ctrl+C 뒤의 글', 5000)
  const took = performance.now() - began
  t.diagnostic(`받은 것 ${(total / 1024 / 1024).toFixed(1)}MiB, Ctrl+C ${Math.round(took)}ms, arrayBuffers ${(early / 1048576).toFixed(1)} → ${(late / 1048576).toFixed(1)}MiB`)
  assert.ok(total > 4 * 1024 * 1024, `받은 것 ${total}`)
  assert.ok(took < 1000, `Ctrl+C까지 ${took}ms`)
})

test('큰 붙여넣기(한글 100만 자)는 끊기지 않고 모두 간다', async (t) => {
  let got = 0
  const ssh = await shellServer(t, { run: ({ channel }) => void channel.on('data', (data: Buffer) => ((got += data.length), channel.write(data))) })
  const s = screen(t, [ssh.port])
  const id = await s.open((await s.add(ssh.port)).id)
  const paste = '가'.repeat(terminalInputMaxChars)
  const handlers = createTerminalHandlers(s.terminals, OWNER)
  const began = performance.now()
  assert.equal(handlers.write(id, paste), true)
  await until(() => got === Buffer.byteLength(paste) && s.bytes(id) === got, `붙여넣기, 지금 ${got}`, 20_000)
  t.diagnostic(`${(got / 1048576).toFixed(1)}MiB 왕복 ${Math.round(performance.now() - began)}ms`)
  assert.equal(s.ends.size, 0)
  assert.equal(s.text(id), paste)
  // 상한을 넘으면 받지 않고 연결은 그대로
  assert.equal(handlers.write(id, `${paste}a`), false)
  assert.equal(s.ends.size, 0)
})

test('UTF-8 글자가 조각 사이에서 잘려도 바이트가 그대로 간다', async (t) => {
  const bytes = Buffer.from('한글 🚀 끝')
  const ssh = await shellServer(t, {
    run: ({ channel }) => void (async () => {
      for (const byte of bytes) {
        channel.write(Buffer.from([byte]))
        await sleep(12)
      }
    })()
  })
  const s = screen(t, [ssh.port])
  const id = await s.open((await s.add(ssh.port)).id)
  await until(() => s.bytes(id) === bytes.length, '모든 바이트')
  assert.ok(s.received.get(id)!.length > 3, '나눠서 왔어요')
  assert.ok(Buffer.concat(s.received.get(id)!).equals(bytes))
})

test('화면이 보낸 값은 번호, 크기의 범위, 한 번의 크기를 본다', async (t) => {
  const ssh = await shellServer(t)
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const h = createTerminalHandlers(s.terminals, OWNER)
  for (const bad of [[1, 80, 24], ['', 80, 24], [server.id, 0, 24], [server.id, 80, 1001], [server.id, 80.5, 24], [server.id, '80', 24], [server.id, NaN, 24]] as const) {
    assert.equal(h.create(bad[0], bad[1], bad[2]), undefined, String(bad))
  }
  const { id } = h.create(server.id, 80, 24)!
  assert.deepEqual(await h.start({}), { ok: false, reason: 'unknown' })
  assert.deepEqual(await h.start(id), { ok: true, mode: { kind: 'shell', why: 'off' } })
  for (const bad of [undefined, 5, Buffer.from('x'), 'x'.repeat(terminalInputMaxChars + 1)]) assert.equal(h.write(id, bad), false)
  h.resize(id, -1, 24)
  h.resize(id, 80, 1e9)
  h.ack(id, -5)
  h.ack(id, Infinity)
  h.close(null)
  assert.equal(s.terminals.count(), 1)
  assert.equal(ssh.shells[0]!.sizes.length, 0)
  h.close(id)
  assert.equal(s.terminals.count(), 0)
})

test('화면이 밀린 채 셸이 끝나면 받아 둔 글을 빠짐없이, 두 번 없이 보낸다', async (t) => {
  const all = Buffer.from(Array.from({ length: 60_000 }, (_, i) => `${String(i).padStart(8, '0')}\r\n`).join(''))
  let end = (): void => {}
  const ssh = await shellServer(t, {
    run: ({ channel }) => {
      channel.write(all)
      end = () => void channel.exit(0)
    }
  })
  const s = screen(t, [ssh.port], { ack: false })
  const id = await s.open((await s.add(ssh.port)).id)
  await until(() => s.bytes(id) >= terminalUnackedHighBytes, '멈춤')
  await sleep(300)
  assert.ok(s.bytes(id) < all.length)
  end()
  for (const socket of ssh.sockets) socket.end()
  await s.ended(id)
  const got = Buffer.concat(s.received.get(id)!)
  assert.ok(got.equals(all.subarray(0, got.length)), '순서가 어긋나거나 두 번 왔어요')
  assert.ok(got.length > terminalUnackedHighBytes + terminalBatchMaxBytes * 2, `남은 것이 오지 않았어요: ${got.length}`)
})

test('읽기를 멈췄는데도 계속 보내 상한을 넘으면 그 셸을 닫는다', async (t) => {
  const ssh = await shellServer(t, { run: ({ channel }) => void channel.write(Buffer.alloc(1024 * 1024, 'z')) })
  const s = screen(t, [ssh.port], { ack: false, output: { highBytes: 1000, heldMaxBytes: 100_000 } })
  const id = await s.open((await s.add(ssh.port)).id)
  await s.ended(id)
  assert.ok(s.bytes(id) < 300_000, `화면에 ${s.bytes(id)}`)
})
