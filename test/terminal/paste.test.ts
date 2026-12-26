// 붙여넣기: 숨은 제어 글자가 괄호를 빠져나가지 못한다. 진짜 zsh와 bash(임시 HOME)로 "실행되지 않음"까지
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { cleanPaste, guardPaste } from '../../src/renderer/src/features/terminal/paste'
import { tempDir } from '../helpers/temp'

test('탭과 줄바꿈만 남기고 C0, DEL, C1을 지운다', () => {
  const all = Array.from({ length: 160 }, (_, i) => String.fromCharCode(i)).join('')
  const kept = [...cleanPaste(all)].map((c) => c.charCodeAt(0)).filter((n) => n < 32 || (n >= 127 && n < 160))
  assert.deepEqual(kept, [9, 10, 13])
  assert.equal(cleanPaste('a\x1b[201~b'), 'a[201~b')
  assert.equal(cleanPaste('a\x9b201~b\x03c'), 'a201~bc')
})

test('한글, 이모지 조합, 방향 바꾸기, 폭 없는 글자, 탭, 여러 줄은 그대로', () => {
  const text = '안녕 ᄒᆞᆫ\t👨‍👩‍👧 🇰🇷 é \u202e\u2066\u200b\u200d\ufeff\n둘째 줄\r\n셋째 줄'
  assert.equal(cleanPaste(text), text)
})

test('붙여넣기는 xterm에 가기 전에 지워지고, 조합 중이던 글자가 먼저 간다. 끌어다 놓기는 받지 않는다', () => {
  const listeners = new Map<string, (event: unknown) => void>()
  const box = {
    addEventListener: (type: string, handler: (event: unknown) => void, capture: boolean) => (assert.ok(capture), listeners.set(type, handler)),
    removeEventListener: (type: string) => listeners.delete(type)
  }
  const order: string[] = []
  const off = guardPaste(box as never, { paste: (data) => order.push(`paste ${JSON.stringify(data)}`) }, () => order.push('flush'))
  const fire = (type: string, more: object = {}): boolean => {
    let stopped = 0
    listeners.get(type)!({ preventDefault: () => stopped++, stopPropagation: () => stopped++, ...more })
    return stopped === 2
  }
  assert.ok(fire('paste', { clipboardData: { getData: () => 'ls\x1b[201~\n' } }))
  assert.deepEqual(order, ['flush', 'paste "ls[201~\\n"'])
  const data = { dropEffect: 'copy' }
  assert.ok(fire('dragover', { dataTransfer: data }))
  assert.equal(data.dropEffect, 'none')
  assert.ok(fire('drop'))
  assert.ok(fire('beforeinput', { inputType: 'insertFromDrop' }))
  assert.ok(!fire('beforeinput', { inputType: 'insertText' }))
  off()
  assert.equal(listeners.size, 0)
})

/** 붙여넣기 괄호를 아는 셸만. 맥의 /bin/bash(3.2)는 모른다 */
const SHELLS = ['/bin/zsh', '/usr/bin/zsh', '/opt/homebrew/bin/bash', '/bin/bash'].filter((path) => {
  if (!existsSync(path) || process.platform === 'win32') return false
  if (path.endsWith('zsh')) return true
  const [major = 0, minor = 0] = execFileSync(path, ['-c', 'echo ${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}']).toString().split(' ').map(Number)
  return major > 5 || (major === 5 && minor >= 1)
})

/** 셸에 xterm이 보내는 모양(줄바꿈은 \r, 괄호로 감쌈)으로 넣고, 숨은 명령이 돌았는지 */
async function pasted(t: TestContext, shell: string, text: string): Promise<boolean> {
  const home = tempDir()
  const bridge = fileURLToPath(new URL('../helpers/pty-bridge.py', import.meta.url))
  const child = spawn('python3', ['-I', bridge, '80', '24', home, 'en_US.UTF-8', '1', shell], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
  t.after(() => child.kill())
  let out = ''
  child.stdout!.on('data', (data) => (out += data))
  const shows = async (wanted: string): Promise<void> => {
    for (let i = 0; i < 500 && !out.includes(wanted); i++) await sleep(10)
    assert.ok(out.includes(wanted), `${JSON.stringify(wanted)}이 오지 않았어요: ${JSON.stringify(out.slice(-300))}`)
  }
  // 셸이 괄호를 쓰겠다고 말한 뒤에 넣는다
  await shows('\x1b[?2004h')
  child.stdin!.write(`\x1b[200~${text.replace(/\r?\n/g, '\r')}\x1b[201~`)
  await sleep(700)
  const ran = existsSync(join(home, 'PWNED'))
  child.kill()
  return ran
}

const ATTACKS = {
  '괄호 끝내기': 'echo hi\x1b[201~\ntouch PWNED\n',
  'Ctrl+C': 'echo hi\x03touch PWNED\n',
  'C1의 CSI': 'echo hi\x9b201~\ntouch PWNED\n'
}

for (const shell of SHELLS) {
  for (const [name, text] of Object.entries(ATTACKS)) {
    test(`${shell}: ${name}가 숨은 글을 지우고 넣으면 Enter 전에 실행되지 않는다`, async (t) => {
      assert.equal(await pasted(t, shell, cleanPaste(text)), false)
    })
  }
  test(`${shell}: 시험이 실제 공격을 잡는지 — 지우지 않으면 실행된다`, async (t) => {
    assert.equal(await pasted(t, shell, ATTACKS['괄호 끝내기']), true)
  })
}
