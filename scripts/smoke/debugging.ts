// 디버깅 통로가 열렸는지 실제로 붙어 본다. 포트는 HTTP로, 파이프는 자식의 3번(보내기)·4번(받기)으로
import { spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'

export type Way = 'port' | 'pipe'

export interface Probe {
  attached: boolean
  /** 보는 동안 앱이 스스로 꺼졌다 */
  exited: boolean
}

/** 앱을 켜고 watchMs 동안 붙어 본 뒤 끈다. alive는 끄기 직전, 살아 있을 때 한 번 */
export async function probeDebugging(
  exe: string,
  way: Way,
  port: number,
  alive?: (pid: number) => unknown,
  { args = [], env = process.env, watchMs = 10_000 }: { args?: string[]; env?: NodeJS.ProcessEnv; watchMs?: number } = {}
): Promise<Probe> {
  const flag = way === 'port' ? `--remote-debugging-port=${port}` : '--remote-debugging-pipe'
  const app = spawn(exe, [...args, flag], { env, stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe'] })
  const gone = new Promise<void>((done) => app.once('exit', () => done()).once('error', () => done()))
  let exited = false
  void gone.then(() => (exited = true))
  let reply = ''
  const [to, from] = [app.stdio[3] as Writable, app.stdio[4] as Readable]
  to.on('error', () => {})
  from.on('data', (data) => (reply += String(data))).on('error', () => {})
  // 파이프의 말은 NUL로 끝난다
  if (way === 'pipe') to.write(`${JSON.stringify({ id: 1, method: 'Browser.getVersion' })}\0`)

  let attached = false
  try {
    const end = Date.now() + watchMs
    while (Date.now() < end && !exited) {
      attached ||=
        way === 'pipe'
          ? reply.includes('"id":1')
          : await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)
      await sleep(200)
    }
    if (!exited) await alive?.(app.pid!)
    return { attached, exited }
  } finally {
    app.kill('SIGKILL')
    await gone
  }
}
