// 진짜 PTY의 bash: 화면 전체를 쓰는 프로그램, 크기 바꾸기, 한글, 끝내기. 임시 HOME. python3이 있는 맥·리눅스에서만
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { OWNER, realShell, screen, shellServer } from '../helpers/terminal'

const python = (): boolean => {
  try {
    execFileSync('python3', ['-I', '-c', 'import pty, termios'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const skip = process.platform === 'win32' || !python() ? '진짜 PTY를 만들 python3이 없어요' : false

/** 화면 전체를 쓰기 시작하고 끝냄 */
const ENTER = '\x1b[?1049h'
const LEAVE = '\x1b[?1049l'

async function bash(t: TestContext, lang?: string, iutf8?: boolean) {
  const ssh = await shellServer(t, { run: realShell(lang, iutf8) })
  const s = screen(t, [ssh.port])
  const id = await s.open((await s.add(ssh.port)).id, 90, 25)
  await s.shows(id, 'PROMPT$ ', 10_000)
  const type = (text: string): void => void s.terminals.write(OWNER, id, text)
  /** 지금부터 새로 온 글에서 */
  const after = async (text: string, wanted: string): Promise<string> => {
    const from = s.text(id).length
    type(text)
    for (let i = 0; i < 800; i++) {
      const fresh = s.text(id).slice(from)
      if (fresh.includes(wanted)) return fresh
      await sleep(10)
    }
    assert.fail(`${JSON.stringify(wanted)}이 오지 않았어요: ${JSON.stringify(s.text(id).slice(from, from + 600))}`)
  }
  return { ...s, id, type, after }
}

test('크기 바꾸기가 셸에 닿는다', { skip }, async (t) => {
  const s = await bash(t)
  await s.after('stty size\r', '25 90')
  s.terminals.resize(OWNER, s.id, 132, 43)
  await sleep(100)
  await s.after('stty size\r', '43 132')
})

test('vim, less, top이 화면 전체를 쓰고 돌아온다', { skip, timeout: 40_000 }, async (t) => {
  const s = await bash(t)
  await s.after('seq 1 500 > numbers.txt; echo ready-$((1+1))\r', 'ready-2')
  await s.after('less numbers.txt\r', ENTER)
  await sleep(300)
  await s.after('q', LEAVE)
  await s.after('vim -u NONE numbers.txt\r', ENTER)
  await sleep(300)
  s.terminals.resize(OWNER, s.id, 100, 30)
  await sleep(300)
  // vim이 새 크기를 안다
  await s.after(':set lines? columns?\r', 'columns=100')
  await s.after(':q\r', LEAVE)
  // top은 맥과 리눅스의 것이 다르다. 화면을 지우고 그린 뒤 q로 끝나는지만
  await s.after('top\r', 'PID')
  await s.after('q', 'PROMPT$ ')
  await s.after('echo back-$((2+3))\r', 'back-5')
})

test('한글이 오가고, IUTF8이면 줄 입력의 백스페이스가 한 글자를 지운다(아니면 1바이트)', { skip }, async (t) => {
  for (const [iutf8, left] of [[true, Buffer.from('가다\n')], [false, Buffer.from([0xea, 0xb0, 0x80, 0xeb, 0x82, 0xeb, 0x8b, 0xa4, 0x0a])]] as const) {
    const s = await bash(t, undefined, iutf8)
    await s.after("echo '안녕하세요'\r", '\r\n안녕하세요\r\n')
    await s.after('cat > line.txt\r', '\n')
    await sleep(200)
    s.type('가나\x7f다\r')
    await sleep(200)
    s.type('\x04')
    await s.after('od -An -tx1 line.txt | tr -d " "\r', left.toString('hex'))
  }
})

test('Ctrl+C는 도는 것을 멈추고, exit는 그 종료 코드로 끝난다', { skip }, async (t) => {
  const s = await bash(t)
  await s.after('yes\r', 'y\r\ny\r\ny')
  const began = performance.now()
  await s.after('\x03', 'PROMPT$ ')
  t.diagnostic(`yes를 Ctrl+C로 ${Math.round(performance.now() - began)}ms`)
  assert.ok(performance.now() - began < 1000)
  s.type('exit 7\r')
  await s.ended(s.id)
  assert.deepEqual({ reason: s.ends.get(s.id)!.reason, code: s.ends.get(s.id)!.code }, { reason: 'exit', code: 7 })
})
