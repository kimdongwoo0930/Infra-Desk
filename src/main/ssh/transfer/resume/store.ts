// 못 끝낸 줄을 디스크에 적어 둔다. 줄의 계획은 줄마다 한 번, 자주 바뀌는 것은 작은 파일 하나에.
// 둘 다 다 쓴 뒤에 바꿔치기해서, 강제로 꺼져도 마지막에 적은 데까지 남는다. 방향을 모른다
import { randomBytes } from 'node:crypto'
import { readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { resumeLinesMax, resumePlanMaxBytes, resumeSaveMs, resumeSaveWaitMs, transferFailuresKept } from '../../../config/transfer'
import { ensureDir, writeAtomic } from '../../../store/jsonDoc'
import type { Work } from '../work'
import type { SavedLine } from './saved'
import { isCount, isName, isRecord, isText, stamp, type Raw } from './check'
import type { Ask, Accepted, LedgerState, Partial as Kept } from './ledger'

const VERSION = 1
const STATE = 'state.json'
const PLAN = /^plan-[0-9a-f]{24}\.jsonl$/
const planName = (key: string): string => `plan-${key}.jsonl`

export interface Snapshot {
  lines: { line: SavedLine; work: Work }[]
  /** 줄 밖의 것(남긴 임시 파일 같은 것). 그대로 적는다 */
  extras: Raw
}

export interface Restored {
  line: SavedLine
  /** 만들었던 폴더 */
  paths: (string | null)[]
  plan: string
  /** 이 줄의 work를 만들었으면 부른다. 계획을 다시 적지 않는다 */
  adopt(work: Work): void
}

export interface StoreOptions {
  dir: string
  snapshot: () => Snapshot
  /** work.plan을 덩어리로 적는다 */
  writePlan: (work: Work, write: (chunk: string) => Promise<unknown>) => Promise<void>
  saveMs?: number
}

// ---- 읽은 것 거르기 ----
const list = <T>(value: unknown, read: (one: unknown) => T | undefined): T[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const out: T[] = []
  for (const one of value) {
    const got = read(one)
    if (got === undefined) return undefined
    out.push(got)
  }
  return out
}

function partialOf(value: unknown): Kept | undefined {
  if (!isRecord(value)) return undefined
  const { temp, mark, uid, mode, restricted, replacing } = value
  const at = stamp(value)
  if (!at || !isText(temp) || !isCount(mark) || mark > at.size) return undefined
  if ((uid !== undefined && !isCount(uid)) || (mode !== undefined && !(isCount(mode) && mode <= 0o777))) return undefined
  return { temp, mark, ...at, ...(uid !== undefined && { uid }), ...(mode !== undefined && { mode }), ...(restricted === true && { restricted }), ...(replacing === true && { replacing }) }
}

/** 화면에 그대로 나갈 글. 길거나 비었거나 제어 문자가 있거나 'undefined'면 버린다 */
const shownText = (value: unknown, max: number): string | undefined =>
  isText(value, max) && value.trim() !== '' && value !== 'undefined' && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value : undefined

const askOf = (value: unknown): Ask | undefined => {
  if (!isRecord(value) || (value['kind'] !== 'source' && value['kind'] !== 'target')) return undefined
  const seen = stamp(value['seen'])
  return seen && { kind: value['kind'], seen, ...(value['began'] === true && { began: true }) }
}

const acceptedOf = (value: unknown): Accepted | undefined => {
  if (!isRecord(value)) return undefined
  const source = stamp(value['source'])
  const target = stamp(value['target'])
  return { ...(source && { source }), ...(target && { target }) }
}

function ledgerOf(value: unknown, total: number): LedgerState | undefined {
  if (!isRecord(value) || !isCount(value['next']) || value['next'] > total) return undefined
  const index = (one: unknown): number | undefined => (isCount(one) && one < total ? one : undefined)
  const pairs = <T>(read: (one: unknown) => T | undefined) => (pair: unknown): [number, T] | undefined => {
    if (!Array.isArray(pair) || pair.length !== 2) return undefined
    const at = index(pair[0])
    const got = read(pair[1])
    return at === undefined || got === undefined ? undefined : [at, got]
  }
  const redo = list(value['redo'], index)
  const failed = list(value['failed'], index)
  const partials = list(value['partials'], pairs(partialOf))
  const asks = list(value['asks'], pairs(askOf))
  const accepted = list(value['accepted'], pairs(acceptedOf))
  const tried = list(value['tried'], pairs((one) => (isName(one) ? one : undefined)))
  if (!redo || !failed || !partials || !asks || !accepted || !tried) return undefined
  return { next: value['next'], redo, failed, partials, asks, accepted, tried }
}

function lineOf(value: unknown): { line: SavedLine; key: string; paths: (string | null)[] } | undefined {
  if (!isRecord(value)) return undefined
  const { id, serverId, address, bound, fingerprint, name, isFolder, direction, folder, skipped, files, filesDone, bytes, bytesDone, key } = value
  const reason = shownText(value['reason'], 300)
  const failures = Array.isArray(value['failures']) ? value['failures'].slice(0, transferFailuresKept).flatMap((one) => shownText(one, 1024) ?? []) : []
  if (!isCount(id) || id === 0 || !isText(serverId, 256)) return undefined
  if (typeof address !== 'string' || address.length > 1024 || (bound !== undefined && !isText(bound, 256)) || (fingerprint !== undefined && !isText(fingerprint, 256))) return undefined
  if (!isName(name) || typeof isFolder !== 'boolean' || (direction !== 'download' && direction !== 'upload') || (folder !== undefined && !isText(folder))) return undefined
  if (!isCount(files) || !isCount(filesDone) || !isCount(bytes) || !isCount(bytesDone) || typeof key !== 'string' || !/^[0-9a-f]{24}$/.test(key)) return undefined
  const ledger = ledgerOf(value['ledger'], files)
  const grown = list(value['grown'], (pair) => (Array.isArray(pair) && isCount(pair[0]) && Number.isSafeInteger(pair[1]) ? ([pair[0], pair[1]] as [number, number]) : undefined))
  const paths = list(value['paths'], (one) => (one === null || isText(one) ? one : undefined))
  if (!ledger || !grown || !paths) return undefined
  const counts = isRecord(skipped) && ['links', 'special', 'badName', 'denied'].every((one) => isCount(skipped[one]))
  return {
    key,
    paths,
    line: {
      id,
      serverId,
      address,
      ...(bound !== undefined && { bound }),
      ...(fingerprint !== undefined && { fingerprint }),
      name,
      isFolder,
      direction,
      ...(folder !== undefined && { folder }),
      ...(counts && { skipped: skipped as unknown as NonNullable<SavedLine['skipped']> }),
      files,
      filesDone: Math.min(filesDone, files),
      bytes,
      bytesDone: Math.min(bytesDone, bytes),
      grown,
      ledger,
      ...(value['admin'] === true && { admin: true as const }),
      ...(reason !== undefined && { reason }),
      ...(failures.length && { failures })
    }
  }
}

async function readSmall(path: string): Promise<string | undefined> {
  const found = await stat(path).catch(() => undefined)
  if (!found?.isFile() || found.size > resumePlanMaxBytes) return undefined
  return readFile(path, 'utf8').catch(() => undefined)
}

export function createStore({ dir, snapshot, writePlan, saveMs = resumeSaveMs }: StoreOptions) {
  const keys = new WeakMap<Work, string>()
  /** 디스크에 있는 계획 */
  const written = new Set<string>()
  /** 다 읽기 전에는 적지 않는다(읽지 못한 줄이 사라진다) */
  let ready = false
  let closed = false
  /** 적어 둔 것이 있다. 없으면 폴더도 만들지 않는다 */
  let exists = false
  /** 디스크의 state.json의 내용. 끌 때 같으면 다시 적지 않는다 */
  let onDisk: string | undefined
  let tail = Promise.resolve()
  let saving = 0
  /** 줄에 서 있고 아직 시작하지 않은 것 */
  let queued = false
  let timer: NodeJS.Timeout | undefined

  const nothing = ({ lines, extras }: Snapshot): boolean => !lines.length && !Object.values(extras).some((value) => Array.isArray(value) && value.length)

  const content = ({ extras }: Snapshot, lines: object[]): string => JSON.stringify({ version: VERSION, ...extras, lines })
  const entry = ({ line, work }: Snapshot['lines'][number], key: string): object => ({ ...line, key, paths: work.folderPaths?.() ?? [] })

  /** 적어도 디스크가 달라지지 않는다 */
  function saved(now: Snapshot): boolean {
    if (!exists && nothing(now)) return true
    const out = now.lines.flatMap((one) => {
      const key = keys.get(one.work)
      return key && written.has(key) ? [entry(one, key)] : []
    })
    return out.length === now.lines.length && content(now, out) === onDisk
  }

  async function save(current: Snapshot): Promise<void> {
    const { lines } = current
    if (!exists && nothing(current)) return
    ensureDir(dir)
    exists = true
    const out: object[] = []
    for (const one of lines) {
      const { work } = one
      let key = keys.get(work)
      if (!key) keys.set(work, (key = randomBytes(12).toString('hex')))
      if (!written.has(key)) {
        await writeAtomic(join(dir, planName(key)), '', (handle) => writePlan(work, (chunk) => handle.writeFile(chunk, 'utf8')))
        written.add(key)
      }
      out.push(entry(one, key))
    }
    const text = content(current, out)
    await writeAtomic(join(dir, STATE), text)
    onDisk = text
    const used = new Set(out.map((one) => planName((one as { key: string }).key)))
    for (const name of await readdir(dir)) {
      if (!PLAN.test(name) || used.has(name)) continue
      written.delete(name.slice('plan-'.length, -'.jsonl'.length))
      await unlink(join(dir, name)).catch(() => {})
    }
  }

  function enqueue(take: () => Snapshot): void {
    saving++
    tail = tail
      .then(() => save(take()))
      // 적지 못해도 전송은 계속한다. 경로는 기록에 남기지 않는다
      .catch((error: unknown) => console.warn('전송 목록을 적지 못했어요', (error as NodeJS.ErrnoException).code ?? ''))
      .finally(() => void saving--)
  }

  function now(): void {
    clearTimeout(timer)
    timer = undefined
    if (queued) return
    queued = true
    enqueue(() => {
      queued = false
      return snapshot()
    })
  }

  return {
    /** 지금 것이 디스크에 적힐 때까지. 디스크가 멈춰 있으면 정한 시간까지만 */
    async flush(): Promise<void> {
      if (!ready || closed) return
      now()
      let waiting: NodeJS.Timeout | undefined
      await Promise.race([tail, new Promise<void>((resolve) => (waiting = setTimeout(resolve, resumeSaveWaitMs)))])
      clearTimeout(waiting)
    },
    /** soon: 곧. 아니면 잠시 모았다가 */
    changed(soon: boolean): void {
      if (!ready || closed) return
      if (soon) now()
      else if (!timer) {
        timer = setTimeout(now, saveMs)
        timer.unref()
      }
    },
    async load(): Promise<{ lines: Restored[]; extras: Raw }> {
      const none = { lines: [], extras: {} }
      const path = join(dir, STATE)
      // 적다가 강제로 꺼지면 남는 것
      for (const name of await readdir(dir).catch(() => [])) if (/\.tmp-[0-9a-f]{12}$/.test(name)) await unlink(join(dir, name)).catch(() => {})
      if (!(await stat(path).catch(() => undefined))) return none
      exists = true
      let state: unknown
      try {
        state = JSON.parse((await readSmall(path)) ?? '')
      } catch {
        state = undefined
      }
      if (!isRecord(state) || state['version'] !== VERSION || !Array.isArray(state['lines'])) {
        // 읽지 못한 것은 덮어쓰지 않고 옮겨 둔다
        await rename(path, `${path}.bad-${Date.now()}`).catch(() => {})
        return none
      }
      const lines: Restored[] = []
      const ids = new Set<number>()
      for (const raw of state['lines'].slice(0, resumeLinesMax)) {
        const found = lineOf(raw)
        if (!found || ids.has(found.line.id)) continue
        const plan = await readSmall(join(dir, planName(found.key)))
        if (plan === undefined) continue
        ids.add(found.line.id)
        lines.push({
          line: found.line,
          paths: found.paths,
          plan,
          adopt(work) {
            keys.set(work, found.key)
            written.add(found.key)
          }
        })
      }
      const { version: _version, lines: _lines, ...extras } = state
      return { lines, extras }
    },
    /** 다 읽어 되살렸다. 이제부터 적는다 */
    open(): void {
      if (closed) return
      ready = true
      now()
    },
    /** 앱이 꺼진다. 지금 것을 적고 그만 적는다 */
    close(): void {
      if (closed) return
      closed = true
      clearTimeout(timer)
      if (!ready) return
      const last = snapshot()
      // 바뀐 것이 없으면 세우지 않는다. 세우면 앱이 끄기를 한 번 막는다. 적는 중이면 그 뒤에 이것이 적혀야 한다
      if (!saving && saved(last)) return
      enqueue(() => last)
    },
    get busy(): boolean {
      return saving > 0
    },
    idle: (): Promise<void> => tail
  }
}
