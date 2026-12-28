// 관리자 통로와 같은 길(로그인 셸 → sudo → root의 /bin/sh)로 멈출 수 있는 글을 주고, 자식이 뜨는지와 입력을 닫으면 함께 끝나는지 본다.
// 안 되면 어디서 멈췄는지 가를 것을 실패 글에 남긴다: 셸의 끝값이나 신호, set -x가 찍은 줄(stderr), 남은 프로세스
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adminScript, rootInput } from '../../src/main/commands/files/common/admin'
import { stoppable } from '../../src/main/commands/files/common/stoppable'
import { stdinScriptLine } from '../../src/main/commands/run'
import { fakeSudo } from './fake-sudo'

/** 묻지 않는 가짜 sudo. 한 번 만들어 같이 쓴다 */
let sudo: string | undefined

const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))

async function within(ms: number, done: () => boolean): Promise<boolean> {
  const from = performance.now()
  while (!done()) {
    if (performance.now() - from > ms) return false
    await sleep(10)
  }
  return true
}

/** 그 셸의 프로세스 그룹에 남은 것. 부모를 잃은 것도 그룹은 같다 */
function left(group: number): string {
  const ran = spawnSync('ps', ['-A', '-o', 'pgid=,pid=,ppid=,stat=,etime=,command='], { encoding: 'utf8' })
  if (ran.status !== 0) return `(ps를 못 돌렸어요: ${ran.error?.message ?? ran.stderr})`
  const ours = ran.stdout.split('\n').filter((line) => Number(line.trim().split(/\s+/)[0]) === group)
  return ours.length ? ['pgid pid ppid stat etime command', ...ours].join('\n') : '(남은 것 없음)'
}

const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** startMs 안에 자식이 뜨지 않거나, 입력을 닫아도 셸이나 자식이 남으면 던진다. 뜨기까지 걸린 ms를 돌려준다 */
export async function stopShell(startMs: number): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'idr-stop-'))
  const file = join(dir, 'pid')
  const body = ['set -x', ...stoppable([`sh -c 'echo $$ > "${file}"; exec sleep 60'`], true)].join('\n')
  const from = performance.now()
  sudo ??= fakeSudo('nopasswd').path
  const marks = { prompt: 'ask-mark:', started: 'go-mark' }
  const { script } = adminScript(sudo, marks, { label: '', script: body, requester: 'user', risk: 'read' })
  const child = spawn('/bin/sh', ['-c', stdinScriptLine(script)], { detached: true, stdio: ['pipe', 'ignore', 'pipe'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } })
  let said = ''
  let ended: string | undefined
  child.stderr.on('data', (data: Buffer) => (said = `${said}${data.toString('utf8')}`.slice(-4000)))
  child.stdin.on('error', (error) => (said += `\n(stdin: ${error.message})`))
  child.on('error', (error) => (ended = `못 띄움: ${error.message}`))
  child.on('exit', (code, signal) => (ended = signal ? `신호 ${signal}` : `끝값 ${code}`))
  const failed = (what: string): Error =>
    new Error(
      [`${what} (${Math.round(performance.now() - from)}ms 기다림)`, `셸 ${child.pid}: ${ended ?? '아직 도는 중'}`, `--- stderr\n${said}`, `--- ps\n${left(child.pid ?? -1)}`].join('\n')
    )
  try {
    child.stdin.write(rootInput(marks.started, body, true))
    const up = (): boolean => existsSync(file) && readFileSync(file, 'utf8').endsWith('\n')
    // 셸이 먼저 끝났으면 더 기다리지 않는다. 자식은 따로 돌 수 있어 잠깐은 더 본다
    await within(startMs, () => up() || ended !== undefined)
    if (ended !== undefined) await within(200, up)
    if (!up()) throw failed('자식이 뜨지 않았어요')
    const took = performance.now() - from
    const sleeping = Number(readFileSync(file, 'utf8'))
    child.stdin.end()
    if (!(await within(10_000, () => ended !== undefined))) throw failed('입력을 닫아도 셸이 끝나지 않았어요')
    // 끝난 자식을 시스템이 거두기까지 잠깐 남아 보인다
    if (!(await within(2000, () => !alive(sleeping)))) throw failed(`자식 ${sleeping}이 남았어요`)
    return took
  } finally {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {
      // 남은 것이 없다
    }
    rmSync(dir, { recursive: true, force: true })
  }
}
