// 형식 버전이 있는 JSON 파일 하나. 임시 파일에 다 쓴 뒤 바꿔치기하고,
// 읽지 못하는 파일은 덮어쓰지 않고 옮겨 둔 뒤 알린다. Electron을 가져오지 않는다
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { open, rename, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Problem } from '../../shared/models/app'
import { platform } from '../system/platform'
import { Queue } from './queue'
import { jsonFileMaxBytes, renameRetryFirstMs } from '../config/files'

export type { Problem }

export type Report = (problem: Problem) => void

export type Raw = Record<string, unknown>

export const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const errorCode = (error: unknown): string =>
  isRecord(error) && typeof error['code'] === 'string' ? error['code'] : ''

/** 사용자에게 보여줄 파일 오류의 이유. 코드는 보여주지 않고 할 일을 말한다 */
const REASONS: Record<string, string> = {
  ENOSPC: '디스크에 남은 공간이 없어요. 공간을 비운 뒤 다시 해 주세요',
  EDQUOT: '디스크에 남은 공간이 없어요. 공간을 비운 뒤 다시 해 주세요',
  EACCES: '파일을 읽거나 쓸 권한이 없어요. 폴더와 파일의 권한과 잠금을 확인해 주세요',
  EPERM: '파일을 읽거나 쓸 권한이 없어요. 폴더와 파일의 권한과 잠금을 확인해 주세요',
  EROFS: '읽기만 할 수 있는 디스크예요. 쓸 수 있는 곳인지 확인해 주세요',
  ENOENT: '폴더나 파일이 없어요. 옮기거나 지우지 않았는지 확인해 주세요',
  ENOTDIR: '폴더가 있어야 할 자리에 파일이 있어요. 그 파일을 옮긴 뒤 다시 해 주세요',
  EEXIST: '같은 이름의 파일이 이미 있어요',
  EBUSY: '다른 프로그램이 파일을 쓰고 있어요. 잠시 뒤 다시 해 주세요',
  EBLOCKED: '읽지 못한 파일이라 덮어쓰지 않아요. 파일 문제를 고친 뒤 앱을 다시 켜 주세요',
  ECHANGED: '확인한 뒤에 파일이 바뀌었어요. 다시 골라주세요'
}

export const reasonOf = (error: unknown): string =>
  REASONS[errorCode(error)] ?? '알 수 없는 문제가 생겼어요. 앱을 다시 켠 뒤 해 주세요'

/** 데이터 폴더는 나만 볼 수 있게 */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (platform().hasFileModes) chmodSync(dir, 0o700)
}

/** Windows에서 잠깐 잡혀 있을 때 나는 오류 */
const HELD = ['EPERM', 'EBUSY', 'EACCES']

const retryable = (error: unknown, attempt: number): boolean =>
  attempt < platform().renameRetries && HELD.includes(errorCode(error))

export async function replaceFile(from: string, to: string, move: typeof rename = rename): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await move(from, to)
    } catch (error) {
      if (!retryable(error, attempt)) throw error
      await new Promise((done) => setTimeout(done, renameRetryFirstMs * 2 ** attempt))
    }
  }
}

/** 켤 때 읽는 동안에 쓴다 */
function replaceFileSync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      if (!retryable(error, attempt)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, renameRetryFirstMs * 2 ** attempt)
    }
  }
}

/** 새 파일에 쓰고 디스크에 내린다. 있으면 EEXIST. 켤 때 읽는 동안에 써서 동기 */
function writeSynced(path: string, data: string | Buffer): void {
  const file = openSync(path, 'wx', 0o600)
  try {
    if (platform().hasFileModes) fchmodSync(file, 0o600)
    writeFileSync(file, data)
    fsyncSync(file)
  } catch (error) {
    try {
      unlinkSync(path)
    } catch {
      // 지우지 못한 것보다 쓰지 못한 까닭을 알린다
    }
    throw error
  } finally {
    closeSync(file)
  }
}

export type WriteText = (handle: FileHandle, text: string) => Promise<void>

const writeText: WriteText = (handle, text) => handle.writeFile(text, 'utf8')

export async function writeAtomic(path: string, text: string, write: WriteText = writeText): Promise<void> {
  const temp = `${path}.tmp-${randomBytes(6).toString('hex')}`
  try {
    const handle = await open(temp, 'wx', 0o600)
    try {
      // umask와 상관없이
      if (platform().hasFileModes) await handle.chmod(0o600)
      await write(handle, text)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await replaceFile(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

const stamp = (): string => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')

export interface DocSpec<T> {
  path: string
  version: number
  /** 파일 내용을 검사해서 돌려준다. 틀렸으면 null. 모르는 필드는 버린다 */
  parse: (raw: Raw) => T | null
  /** 파일에 적을 내용. version은 여기서 붙이지 않는다 */
  serialize: (data: T) => object
  /** 파일이 없거나 읽지 못했을 때의 값 */
  fallback: () => T
  /** 옛 버전 n을 n+1 모양으로 */
  migrations?: Record<number, (old: Raw) => Raw>
  write?: WriteText
  /** 옛 버전의 파일을 읽되 새 모양으로 바꿔 쓰지 않을 때 true */
  keep?: (data: T) => boolean
  /** 옮겨 둔 뒤 어떻게 시작하는지 */
  startNote?: string
}

/**
 * missing: 파일이 없었다. moved: 읽지 못해서 옮겨 뒀다.
 * blocked: 읽지도 옮기지도 못해서, 덮어쓰지 않게 저장을 막는다
 */
export type LoadState = 'loaded' | 'missing' | 'moved' | 'blocked'

export class JsonDoc<T> {
  data: T
  state: LoadState = 'missing'
  private readonly queue = new Queue()
  private readonly spec: DocSpec<T>

  constructor(spec: DocSpec<T>) {
    this.spec = spec
    this.data = spec.fallback()
  }

  get name(): string {
    return basename(this.spec.path)
  }

  /** 읽지 못해 옮겨 둔 사본이 폴더에 있는지 */
  movedCopies(): string[] {
    try {
      return readdirSync(dirname(this.spec.path)).filter(
        (entry) => entry.startsWith(`${this.name}.broken-`) || entry.startsWith(`${this.name}.newer-`)
      )
    } catch {
      return []
    }
  }

  /** 창을 만들기 전에 읽어야 해서 동기 */
  load(report: Report): void {
    const { path } = this.spec
    this.removeLeftovers()
    let text: string
    try {
      const info = statSync(path)
      if (!info.isFile()) return this.block(report, '파일이 아니에요')
      if (info.size > jsonFileMaxBytes) return this.moveAside(report, 'broken')
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return
      return this.block(report, reasonOf(error))
    }
    try {
      if (platform().hasFileModes) chmodSync(path, 0o600)
    } catch {
      // 권한을 못 고쳐도 읽은 것은 쓴다
    }

    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return this.moveAside(report, 'broken')
    }
    if (!isRecord(raw)) return this.moveAside(report, 'broken')
    const version = raw['version']
    if (typeof version !== 'number' || !Number.isInteger(version)) return this.moveAside(report, 'broken')
    if (version > this.spec.version) return this.moveAside(report, 'newer')

    let next = raw
    for (let at = version; at < this.spec.version; at++) {
      const migrate = this.spec.migrations?.[at]
      if (!migrate) return this.moveAside(report, 'broken')
      next = { ...migrate(next), version: at + 1 }
    }
    const data = this.spec.parse(next)
    if (data === null) return this.moveAside(report, 'broken')

    if (version < this.spec.version && !this.spec.keep?.(data)) {
      // 바꾸기 전 파일을 남긴다
      try {
        this.backUp(version)
        const temp = `${path}.tmp-migrate`
        writeSynced(temp, this.text(data))
        replaceFileSync(temp, path)
      } catch (error) {
        this.data = data
        return this.block(report, reasonOf(error))
      }
    }
    this.data = data
    this.state = 'loaded'
  }

  /** 저장에 성공해야 data가 바뀐다 */
  save(next: T): Promise<void> {
    return this.queue.run(async () => {
      if (this.state === 'blocked') {
        throw Object.assign(new Error(`${this.name}을 읽지 못해서 저장하지 않아요`), { code: 'EBLOCKED' })
      }
      await writeAtomic(this.spec.path, this.text(next), this.spec.write)
      this.data = next
      this.state = 'loaded'
    })
  }

  private text(data: T): string {
    return `${JSON.stringify({ version: this.spec.version, ...this.spec.serialize(data) }, null, 2)}\n`
  }

  private backUp(version: number): void {
    const { path } = this.spec
    const before = readFileSync(path)
    try {
      writeSynced(`${path}.v${version}.backup`, before)
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
      writeSynced(`${path}.v${version}-${stamp()}.backup`, before)
    }
  }

  private moveAside(report: Report, kind: 'broken' | 'newer'): void {
    const target = `${this.spec.path}.${kind}-${stamp()}-${randomBytes(2).toString('hex')}`
    try {
      replaceFileSync(this.spec.path, target)
    } catch (error) {
      return this.block(report, reasonOf(error))
    }
    this.state = 'moved'
    report({
      title:
        kind === 'newer'
          ? `${this.name}은 더 새 버전의 앱이 만든 파일이에요`
          : `${this.name}을 읽지 못했어요`,
      body: `${this.spec.startNote ?? '빈 상태로 시작해요'}. 원래 파일은 ${target}에 옮겨 뒀어요. ${
        kind === 'newer'
          ? `이 파일을 쓰려면 앱을 끄고 이름을 ${this.name}으로 되돌린 뒤 더 새 버전으로 열어 주세요`
          : `되돌리려면 앱을 끄고, 파일을 고친 뒤 이름을 ${this.name}으로 바꿔 주세요`
      }`
    })
  }

  private block(report: Report, why: string): void {
    this.state = 'blocked'
    report({
      title: `${this.name}을 읽지 못했어요`,
      body: `${why}. 파일을 덮어쓰지 않게 이번에는 저장하지 않아요. 고친 뒤 앱을 다시 켜 주세요 · ${this.spec.path}`
    })
  }

  /** 쓰다가 꺼지면 남는 임시 파일 */
  private removeLeftovers(): void {
    const dir = dirname(this.spec.path)
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.startsWith(`${this.name}.tmp`)) unlinkSync(join(dir, entry))
      }
    } catch {
      // 폴더가 아직 없거나 못 지워도 읽기는 한다
    }
  }
}
