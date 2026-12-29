// 진짜 tmux를 쓰는 시험의 도우미. exec를 이 Mac의 /bin/sh로 돌리는 127.0.0.1의 SSH 서버.
// HOME과 TMUX_TMPDIR이 임시 폴더라 사용자의 tmux 소켓과 설정은 건드리지 않는다.
// TMUX_TEST_DIR에 tmux가 있는 폴더를 주면 그 판으로 돈다
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'
import { createRequire } from 'node:module'
import type { Terminal } from '@xterm/xterm'
import type ssh2 from 'ssh2'
import { feed, realShell, shellServer } from './terminal'
import { until } from './pool'
import { removeDir } from './temp'

const dirs = [process.env['TMUX_TEST_DIR'], ...(process.env['PATH'] ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin']
export const tmuxPath = dirs.map((dir) => dir && join(dir, 'tmux')).find((path): path is string => Boolean(path) && existsSync(path!))
export const noTmux = process.platform === 'win32' || !tmuxPath ? 'tmux가 없어요' : false
export const tmuxVersion = tmuxPath ? execFileSync(tmuxPath, ['-V']).toString().trim() : ''

export async function tmuxServer(t: TestContext, { perConnection = 10, shell = '/bin/bash', path, rewrite = (command: string) => command, unanswered, lang = 'en_US.UTF-8' }: { perConnection?: number; shell?: string; path?: string; rewrite?: (command: string) => string; unanswered?: (command: string) => boolean; lang?: string } = {}) {
  // 유닉스 소켓의 경로는 100자 남짓까지라 /tmp에 만든다
  const home = mkdtempSync('/tmp/idt-')
  writeFileSync(join(home, '.bash_profile'), "PS1='P> '\nexport BASH_SILENCE_DEPRECATION_WARNING=1\n")
  // zsh는 시작 파일이 하나도 없으면 처음 쓰는 사람의 메뉴를 띄워 글쇠를 기다리고, 배포판의 /etc/zshrc는 물을 수 있다
  writeFileSync(join(home, '.zshenv'), "unsetopt global_rcs\nPS1='P> '\n")
  const env = { HOME: home, TMUX_TMPDIR: home, SHELL: shell, PATH: path ?? `${tmuxPath ? `${join(tmuxPath, '..')}:` : ''}/usr/bin:/bin:/usr/sbin:/sbin`, LANG: lang }
  const commands: string[] = []
  const running = new Set<ReturnType<typeof spawn>>()

  const exec = (command: string, channel: ssh2.ServerChannel): void => {
    commands.push(command)
    const child = spawn('/bin/sh', ['-c', rewrite(command)], { env, cwd: home })
    running.add(child)
    feed(channel, child)
    child.stdout.pipe(channel, { end: false })
    child.stderr.pipe(channel.stderr, { end: false })
    channel.on('error', () => {})
    // sshd는 채널이 닫히면 표준 입력을 닫을 뿐이다
    channel.on('close', () => {
      child.stdin.end()
      child.stdout.resume()
    })
    child.on('close', (code) => {
      running.delete(child)
      channel.exit(code ?? 1)
      channel.end()
    })
  }

  /** 명령은 돌리고 답은 보내지 않는다 */
  const swallow = (command: string): boolean => {
    if (!unanswered?.(command)) return false
    commands.push(command)
    spawnSync('/bin/sh', ['-c', rewrite(command)], { env, cwd: home, input: '', timeout: 10_000 })
    return true
  }

  const ssh = await shellServer(t, { perConnection, run: realShell(lang, true, path), exec, ...(unanswered && { swallow }) })

  /** 시험에서 서버 쪽을 직접 본다 */
  const tmux = (...args: string[]): string => (tmuxPath ? spawnSync(tmuxPath, ['-L', 'infradesk', ...args], { env, encoding: 'utf8' }).stdout : '')
  const sessions = (): string[] => tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean)

  t.after(async () => {
    tmux('kill-server')
    for (const child of running) child.kill('SIGKILL')
    // 옛 판은 출력 중에 끊긴 뒤 서버가 남는 일이 있다. 이 임시 폴더를 쓰는 것만 pid로 끈다
    for (const pid of leftovers(home)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // 그 사이에 끝났다
      }
    }
    removeDir(home)
  })
  return { ...ssh, home, env, commands, tmux, sessions }
}

/** 임시 폴더의 소켓을 열고 있는 tmux의 pid */
export function leftovers(home: string): number[] {
  const found = spawnSync('lsof', ['-U', '-Fpn'], { encoding: 'utf8' }).stdout ?? ''
  const pids = new Set<number>()
  let pid = 0
  for (const line of found.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (pid > 1 && line.startsWith('n') && line.includes(`${home.slice(4)}/tmux-`)) pids.add(pid)
  }
  return [...pids]
}

Object.assign(globalThis, { window: globalThis, self: globalThis })
const xterm = createRequire(import.meta.url)('@xterm/xterm') as { Terminal: typeof Terminal }

/** 화면이 받은 바이트를 진짜 xterm.js에 그려 본다 */
export async function draw(chunks: readonly Buffer[], cols = 80, rows = 24) {
  const terminal = new xterm.Terminal({ cols, rows, scrollback: 250_000, allowProposedApi: true })
  for (const chunk of chunks) terminal.write(chunk)
  await new Promise<void>((done) => terminal.write('', done))
  const buffer = terminal.buffer.active
  const lines = Array.from({ length: buffer.length }, (_, y) => buffer.getLine(y)!.translateToString(true))
  return { terminal, lines, text: lines.join('\n') }
}

export { until }
