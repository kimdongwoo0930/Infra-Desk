// tmux 터미널 시험이 같이 쓰는 차림: tmux가 있는 SSH 서버, 화면, 탭 하나를 여는 것
import assert from 'node:assert/strict'
import { type TestContext } from 'node:test'
import { OWNER, screen, type ScreenOptions } from './terminal'
import { noTmux, tmuxServer, tmuxVersion, until } from './tmux'

/** 3.0보다 낮으면 일반 셸로 연다 */
const tooOld = /^tmux [12]\./.test(tmuxVersion)

export async function start(t: TestContext, options: ScreenOptions = {}, server: Parameters<typeof tmuxServer>[1] = {}) {
  const ssh = await tmuxServer(t, server)
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, ...options })
  const saved = await s.add(ssh.port)
  const chunks = (id: string): Buffer[] => s.received.get(id) ?? []
  const type = (id: string, text: string): void => assert.equal(s.terminals.write(OWNER, id, text), true)
  /** 명령이 다 돌면 찍히는 표시를 기다린다. 친 글의 되울림과 섞이지 않게 둘로 나눠 적는다 */
  let marks = 0
  const run = async (id: string, command: string, ms = 20_000): Promise<void> => {
    const n = ++marks
    type(id, `${command}; echo "MARK""${n}"\r`)
    await s.shows(id, `MARK${n}`, ms)
  }
  async function tab(cols = 80, rows = 24) {
    const info = s.terminals.create(OWNER, saved.id, cols, rows)!
    const result = await s.terminals.start(OWNER, info.id)
    assert.ok(result.ok, JSON.stringify(result))
    await s.shows(info.id, 'P> ')
    return { id: info.id, mode: result.mode }
  }
  /** 화면이 새로 고쳐진 것처럼: 채널만 닫고, 같은 세션을 쥔 채 다시 붙으려면 연결을 끊는다 */
  const cut = async (id: string): Promise<void> => {
    for (const connection of ssh.sockets) connection.destroy()
    await until(() => s.ends.has(id), '끊김 알림')
    assert.equal(s.ends.get(id)!.reason, 'lost')
    s.ends.delete(id)
    s.received.set(id, [])
  }
  const again = async (id: string) => {
    const result = await s.terminals.start(OWNER, id)
    assert.ok(result.ok, JSON.stringify(result))
    return result.mode
  }
  return { ssh, s, saved, chunks, type, run, tab, cut, again }
}

export const skip = { skip: noTmux || (tooOld && '3.0보다 낮은 tmux'), timeout: 90_000 }
