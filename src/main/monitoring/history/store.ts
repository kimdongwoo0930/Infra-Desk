// 모니터링 기록 파일. monitoring/<서버 id>/YYYY-MM-DD.jsonl. 쓰고 지우는 일은 한 줄로 서서,
// 지우는 동안 새 줄이 끼어들어 되살아나지 않는다. 적지 못해도 읽기는 이어 간다. Electron을 가져오지 않는다
import { constants } from 'node:fs'
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Problem } from '../../../shared/models/app'
import { dayMs } from '../../../shared/config/time'
import { historyCleanupCheckMs, historyDayMaxBytes, historyFutureSlackMs, historyReadBytes } from '../../config/monitoring'
import { errorCode, reasonOf } from '../../store/jsonDoc'
import { openRegular, ownDir } from '../../store/ownFiles'
import { Queue } from '../../store/queue'
import { decode, encode, type Line } from './format'

/** 서버 id는 우리가 만든 모양(randomUUID)만 경로에 쓴다 */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

export interface HistoryOptions {
  /** 데이터 폴더의 monitoring */
  dir: string
  keepDays: () => number
  report: (problem: Problem) => void
  now?: () => number
}

const two = (n: number): string => String(n).padStart(2, '0')
/** 이 컴퓨터의 날짜 */
export const dayOf = (at: number): string => {
  const date = new Date(at)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}
/** 날짜끼리 빼려고. 서머타임의 영향을 받지 않는다 */
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / dayMs

export function createHistory({ dir, keepDays, report, now = Date.now }: HistoryOptions) {
  const queue = new Queue()
  /** 지운 서버. 뒤늦게 온 줄을 버린다 */
  const removed = new Set<string>()
  let reported = false
  let cleanedOn = ''
  let timer: NodeJS.Timeout | undefined

  function failed(error: unknown): void {
    if (reported) return
    reported = true
    report({ title: '모니터링 기록을 남기지 못했어요', body: `${reasonOf(error)}. 서버의 값은 계속 읽어요` })
  }

  const isOwn = async (path: string): Promise<boolean> => (await lstat(path).catch(() => undefined))?.isDirectory() === true

  /** 그 서버의 폴더에 있는 우리 이름의 보통 파일 */
  async function files(id: string): Promise<{ day: string; path: string; size: number }[]> {
    const folder = join(dir, id)
    if (!ID.test(id) || !(await isOwn(dir)) || !(await isOwn(folder))) return []
    const found: { day: string; path: string; size: number }[] = []
    for (const name of await readdir(folder)) {
      const day = FILE.exec(name)?.[1]
      if (!day) continue
      const path = join(folder, name)
      const stats = await lstat(path).catch(() => undefined)
      if (stats?.isFile()) found.push({ day, path, size: stats.size })
    }
    return found.sort((a, b) => a.day.localeCompare(b.day))
  }

  async function servers(): Promise<string[]> {
    if (!(await isOwn(dir))) return []
    return (await readdir(dir)).filter((name) => ID.test(name))
  }

  /** 파일을 지우고 빈 폴더도. 링크인 폴더 안은 보지 않는다 */
  async function wipe(id: string, keep: (day: string) => boolean): Promise<void> {
    for (const { day, path } of await files(id)) {
      if (keep(day)) continue
      await unlink(path).catch((error) => {
        if (errorCode(error) !== 'ENOENT') throw error
      })
    }
    // 다른 것이 있으면 남는다
    await rmdir(join(dir, id)).catch(() => {})
  }

  async function append(id: string, line: Line): Promise<void> {
    await ownDir(dir)
    await ownDir(join(dir, id))
    const handle = await openRegular(join(dir, id, `${dayOf(line.at)}.jsonl`), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT)
    try {
      await handle.chmod(0o600).catch(() => {})
      const { size } = await handle.stat()
      if (size >= historyDayMaxBytes) return
      // 쓰다 만 줄에 이어 붙이지 않는다
      let gap = ''
      if (size > 0) {
        const last = Buffer.alloc(1)
        await handle.read(last, 0, 1, size - 1)
        if (last[0] !== 10) gap = '\n'
      }
      await handle.appendFile(gap + encode(line), 'utf8')
    } finally {
      await handle.close()
    }
  }

  /** 파일을 조금씩 읽는다. 조각 사이에 다른 일이 돈다 */
  async function readFile(path: string, each: (line: Line) => void, enough: () => boolean = () => false): Promise<void> {
    const handle = await openRegular(path, constants.O_RDONLY)
    try {
      const chunk = Buffer.alloc(historyReadBytes)
      let at = 0
      let rest = Buffer.alloc(0)
      while (at < historyDayMaxBytes && !enough()) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, at)
        if (bytesRead === 0) break
        at += bytesRead
        const data = Buffer.concat([rest, chunk.subarray(0, bytesRead)])
        const end = data.lastIndexOf(10)
        // 끝나지 않은 줄은 다음 조각과 잇는다. 마지막까지 안 끝난 줄은 쓰다 만 것이다
        rest = data.subarray(end + 1)
        if (rest.length > historyReadBytes) rest = Buffer.alloc(0)
        for (const text of data.toString('utf8', 0, end + 1).split('\n')) {
          const line = text && decode(text)
          if (line) each(line)
        }
      }
    } finally {
      await handle.close()
    }
  }

  /** keepDays가 지난 날의 파일을 지운다 */
  async function clean(today: string): Promise<void> {
    const oldest = dayNumber(today) - keepDays()
    for (const id of await servers()) await wipe(id, (day) => !(dayNumber(day) < oldest))
  }

  const cleanIfNewDay = (): Promise<void> =>
    queue.run(async () => {
      const today = dayOf(now())
      const done = `${today} ${keepDays()}`
      if (done === cleanedOn) return
      cleanedOn = done
      await clean(today).catch(failed)
    })

  return {
    append(id: string, line: Line): Promise<void> {
      if (!ID.test(id)) return Promise.resolve()
      void cleanIfNewDay()
      return queue.run(async () => {
        if (!removed.has(id)) await append(id, line).catch(failed)
      })
    },

    /** from부터의 줄을 시각 순서로. 앞선 시각의 줄(되돌린 시계)은 버린다 */
    async read(id: string, from: number): Promise<Line[]> {
      await queue.idle()
      const lines: Line[] = []
      const until = now() + historyFutureSlackMs
      const first = dayOf(from)
      for (const { day, path } of await files(id).catch(() => [])) {
        if (day < first) continue
        await readFile(path, (line) => line.at >= from && line.at <= until && lines.push(line)).catch(() => {})
      }
      return lines.sort((a, b) => a.at - b.at)
    },

    /** 남아 있는 가장 오래된 줄의 시각 */
    async first(id: string): Promise<number | undefined> {
      await queue.idle()
      for (const { path } of await files(id).catch(() => [])) {
        let found: number | undefined
        // 한 파일 안의 줄은 시계를 되돌리지 않았으면 시각 순서다. 첫 조각이면 충분해서 다 읽지 않는다
        await readFile(path, (line) => !line.moved && (found = Math.min(found ?? line.at, line.at)), () => found !== undefined).catch(() => {})
        if (found !== undefined) return found
      }
      return undefined
    },

    removeServer(id: string): Promise<void> {
      removed.add(id)
      return queue.run(() => (ID.test(id) ? wipe(id, () => false).catch(failed) : Promise.resolve()))
    },

    /** [기록 지우기]. 못 지운 것이 있으면 던진다 */
    async clear(): Promise<void> {
      let error: unknown
      await queue.run(async () => {
        try {
          for (const id of await servers()) await wipe(id, () => false)
        } catch (caught) {
          error = caught
        }
      })
      if (error) throw error
    },

    async usage(): Promise<number> {
      await queue.idle()
      let total = 0
      for (const id of await servers().catch(() => [])) for (const file of await files(id).catch(() => [])) total += file.size
      return total
    },

    /** 날짜나 보관 기간이 달라졌으면 지난 것을 지운다 */
    cleanup: cleanIfNewDay,

    /** 켤 때. 지난 것을 지우고, 켜 둔 채로 날짜가 바뀌는 것을 본다 */
    start(): void {
      void cleanIfNewDay()
      timer = setInterval(() => void cleanIfNewDay(), historyCleanupCheckMs)
      timer.unref()
    },
    stop(): void {
      clearInterval(timer)
    },
    get busy(): boolean {
      return queue.busy
    },
    idle: (): Promise<void> => queue.idle()
  }
}

export type History = ReturnType<typeof createHistory>
