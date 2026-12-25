// 앱이 서버에서 실행한 명령을 이 PC에 남긴다. logs/commands-YYYY-MM-DD.jsonl, 한 줄에 하나.
// 기록하지 못해도 명령은 이어서 한다. 심볼릭 링크를 따라가 쓰거나 지우지 않는다. Electron을 가져오지 않는다
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, unlink, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { Problem } from '../../shared/models/app'
import { dayMs } from '../../shared/config/time'
import { errorCode, reasonOf } from '../store/jsonDoc'
import { Queue } from '../store/queue'
import { platform } from '../system/platform'
import { commandLogCleanupCheckMs, commandLogDayMaxBytes, commandLogNameMaxChars, commandLogReadBytes } from '../config/files'
import type { CommandEntry, Recorder } from './record'

/** 줄의 모양이 바뀌면 올린다 */
const FORMAT = 1
const FILE = /^commands-(\d{4})-(\d{2})-(\d{2})\.jsonl$/
/** 그날의 상한을 넘었다는 줄의 앞부분. 건수에 넣지 않는다 */
const FULL = `{"v":${FORMAT},"full":true`
const TAIL_BYTES = 200
const NEWLINE = 10

export interface CommandLogOptions {
  /** 데이터 폴더의 logs */
  dir: string
  /** 설정의 "기록 보관" */
  keepDays: () => number
  report: (problem: Problem) => void
  now?: () => Date
  maxDayBytes?: number
}

const two = (n: number): string => String(n).padStart(2, '0')
/** 이 PC의 날짜 */
const dayOf = (date: Date): string => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
/** 날짜끼리 빼려고. 서머타임의 영향을 받지 않는다 */
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / dayMs

export function createCommandLog({ dir, keepDays, report, now = () => new Date(), maxDayBytes = commandLogDayMaxBytes }: CommandLogOptions) {
  const queue = new Queue()
  let reported = false
  let cleanedOn = ''
  /** 상한 줄을 적은 날 */
  let fullOn = ''
  let timer: NodeJS.Timeout | undefined

  function failed(error: unknown): void {
    if (reported) return
    reported = true
    report({ title: '명령 기록을 남기지 못했어요', body: `${reasonOf(error)}. 명령은 그대로 실행했어요` })
  }

  /** 우리 폴더가 아니면(링크 등) 쓰지도 지우지도 않는다 */
  async function ownDir(): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(dir)).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
    if (platform().hasFileModes) await chmod(dir, 0o700)
  }

  /** 보통 파일만 연다. 링크는 따라가지 않고, 다른 곳과 이어진 파일(하드 링크)에는 쓰지 않는다 */
  async function openRegular(path: string, flags: number): Promise<FileHandle> {
    // O_NOFOLLOW가 없는 곳(Windows)을 위해 먼저 본다
    const before = await lstat(path).catch((error) => {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    })
    const blocked = (): Error => Object.assign(new Error('not a regular file'), { code: 'EEXIST' })
    if (before && !before.isFile()) throw blocked()
    const handle = await open(path, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600)
    const stats = await handle.stat()
    if (!stats.isFile() || stats.nlink > 1) {
      await handle.close()
      throw blocked()
    }
    return handle
  }

  async function lastBytes(handle: FileHandle, size: number): Promise<string> {
    const length = Math.min(size, TAIL_BYTES)
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length)
    return buffer.toString('utf8')
  }

  const endsFull = (tail: string): boolean => tail.split('\n').filter(Boolean).at(-1)?.startsWith(FULL) ?? false

  /** 상한 줄이 이미 있는지. 뒤에 변경·위험 명령이 붙었을 수 있어 마지막 줄만 보지 않는다 */
  const marked = async (handle: FileHandle): Promise<boolean> => `\n${await handle.readFile('utf8')}`.includes(`\n${FULL}`)

  async function append(at: Date, line: string, always: boolean): Promise<void> {
    await ownDir()
    const handle = await openRegular(join(dir, `commands-${dayOf(at)}.jsonl`), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT)
    try {
      if (platform().hasFileModes) await handle.chmod(0o600)
      const { size } = await handle.stat()
      const tail = size > 0 ? await lastBytes(handle, size) : ''
      // 쓰다 만 줄에 이어 붙이지 않는다
      const gap = tail && !tail.endsWith('\n') ? '\n' : ''
      let text = line
      if (!always) {
        const day = dayOf(at)
        if (fullOn === day || endsFull(tail)) return
        if (size + Buffer.byteLength(line) > maxDayBytes) {
          fullOn = day
          if (await marked(handle)) return
          text = `${FULL},"at":"${at.toISOString()}"}\n`
        }
      }
      await handle.appendFile(gap + text, 'utf8')
    } finally {
      await handle.close()
    }
  }

  /** keepDays가 지난 날의 파일을 지운다. 이름이 정확히 맞는 보통 파일만 */
  async function clean(today: string): Promise<void> {
    await ownDir()
    const oldest = dayNumber(today) - keepDays()
    for (const name of await readdir(dir)) {
      const match = FILE.exec(name)
      if (!match) continue
      const day = `${match[1]}-${match[2]}-${match[3]}`
      const number = dayNumber(day)
      // 2026-13-40 같은 것은 우리가 만든 이름이 아니다
      if (!Number.isInteger(number) || new Date(number * dayMs).toISOString().slice(0, 10) !== day || number >= oldest) continue
      const path = join(dir, name)
      if ((await lstat(path)).isFile()) await unlink(path)
    }
  }

  /** 날짜가 바뀌었으면 한 번 정리한다 */
  function cleanIfNewDay(): Promise<void> {
    return queue.run(async () => {
      const today = dayOf(now())
      if (today === cleanedOn) return
      cleanedOn = today
      await clean(today).catch(failed)
    })
  }

  /** 파일의 기록 수. 조금씩 읽어서 그 사이에 다른 일이 돈다 */
  async function countFile(path: string): Promise<number> {
    const handle = await openRegular(path, constants.O_RDONLY)
    try {
      const chunk = Buffer.alloc(commandLogReadBytes)
      let lines = 0
      let size = 0
      /** 앞 조각에서 끝나지 않은 줄의 앞부분 */
      let head = ''
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, size)
        if (bytesRead === 0) break
        let from = 0
        for (let i = chunk.indexOf(NEWLINE); i >= 0 && i < bytesRead; i = chunk.indexOf(NEWLINE, i + 1)) {
          // 상한 줄은 건수가 아니다
          if (!(head + chunk.toString('latin1', from, Math.min(i, from + FULL.length))).startsWith(FULL)) lines++
          head = ''
          from = i + 1
        }
        head = (head + chunk.toString('latin1', from, Math.min(bytesRead, from + FULL.length))).slice(0, FULL.length)
        size += bytesRead
      }
      return lines
    } finally {
      await handle.close()
    }
  }

  const recorder: Recorder['record'] = ({ server, requester, risk, label, command, result, exit, ms }: CommandEntry) => {
    const at = now()
    const line = `${JSON.stringify({
      v: FORMAT,
      at: at.toISOString(),
      server: { ...(server.id && { id: server.id }), name: Array.from(server.name).slice(0, commandLogNameMaxChars).join('') },
      by: requester,
      risk,
      label,
      command,
      result,
      ...(exit !== undefined && { exit }),
      ms
    })}\n`
    void cleanIfNewDay()
    void queue.run(() => append(at, line, risk !== 'read').catch(failed))
  }

  return {
    record: recorder,

    /** 켤 때. 지난 것을 지우고, 켜 둔 채로 날짜가 바뀌는 것을 본다 */
    start(): void {
      void cleanIfNewDay()
      timer = setInterval(() => void cleanIfNewDay(), commandLogCleanupCheckMs)
      timer.unref()
    },

    async count(): Promise<number> {
      await queue.idle()
      let total = 0
      try {
        if (!(await lstat(dir)).isDirectory()) return 0
        for (const name of await readdir(dir)) {
          if (FILE.test(name)) total += await countFile(join(dir, name)).catch(() => 0)
        }
      } catch {
        // 아직 기록이 없다
      }
      return total
    },

    /** 쓰던 것이 있는지 */
    get busy(): boolean {
      return queue.busy
    },
    idle: (): Promise<void> => queue.idle(),
    stop(): void {
      clearInterval(timer)
    }
  }
}

export type CommandLog = ReturnType<typeof createCommandLog>
