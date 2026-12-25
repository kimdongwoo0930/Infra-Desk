// secrets.json: 서버 비밀번호와 저장을 고른 키 암호를 암호화해서. 평문은 쓰지 않는다.
// 암호화하는 글 안에 종류를 적고, 서버 비밀번호에는 보낼 곳(주소·포트·사용자)을, 키 암호에는 키 id를 함께 넣는다.
// servers.json을 바꾸거나 암호문을 다른 자리로 옮겨서는 저장한 비밀값이 다른 곳으로 가지 않는다.
// 파일을 버전 1 모양으로 통째로 되돌리는 것은 막지 못한다. 버전 1 읽기를 뺄 때 닫힌다
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Server } from '../../shared/models/server'
import { sameAddress } from '../../shared/rules/serverRules'
import { isRecord, JsonDoc, type Report, type WriteText } from './jsonDoc'
import { Queue } from './queue'

/** 실제로는 safeStorage(OS 키체인). 테스트에서는 바꿔 끼운다 */
export interface Cipher {
  /** 파일에 적어 둔다. 다른 방식으로 암호화한 것과 섞지 않는다 */
  kind: 'safeStorage' | 'test'
  available(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
}

/** 암호화하지 못했다. 평문으로 대신 저장하지 않는다 */
export class NoEncryption extends Error {
  constructor() {
    super('암호화를 쓸 수 없어요')
  }
}

export type ServerSecretId = `server:${string}`
export type KeySecretId = `key:${string}`
export type SecretId = ServerSecretId | KeySecretId

/** 비밀번호를 보낼 곳 */
export type Place = Pick<Server, 'host' | 'port' | 'user'>

/** 묶은 글의 머리. 비밀번호와 키 암호 칸에는 줄바꿈을 넣을 수 없어서 버전 1의 것과 섞이지 않는다 */
const BOUND = '\nto\n'
const KEY_HEAD = '\nkey\n'

const bindPassword = (password: string, { host, port, user }: Place): string =>
  BOUND + JSON.stringify([host, port, user, password])

const bindPassphrase = (id: KeySecretId, passphrase: string): string =>
  KEY_HEAD + JSON.stringify([id.slice('key:'.length), passphrase])

/** 머리 뒤의 배열. 모양이 다르면 undefined. JSON 오류 글에는 값이 섞일 수 있어 밖으로 내지 않는다 */
function fields(text: string, head: string, shape: ('string' | 'number')[]): unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(text.slice(head.length))
    return Array.isArray(value) && value.length === shape.length && shape.every((type, i) => typeof value[i] === type) ? value : undefined
  } catch {
    return undefined
  }
}

/** 꺼낸 글에서 그 곳의 비밀번호. 다른 곳의 것이면 undefined */
function passwordFor(text: string, to: Place): string | undefined {
  const found = fields(text, BOUND, ['string', 'number', 'string', 'string']) as [string, number, string, string] | undefined
  if (!found) return undefined
  const [host, port, user, password] = found
  return sameAddress({ host, port }, to) && user === to.user ? password : undefined
}

/** 그 키의 암호. 다른 키의 것이면 undefined */
function passphraseFor(text: string, id: KeySecretId): string | undefined {
  const found = fields(text, KEY_HEAD, ['string', 'string']) as [string, string] | undefined
  return found && `key:${found[0]}` === id ? found[1] : undefined
}

/** 암호문 그대로. unbound는 버전 1에서 온 것 가운데 아직 묶지 않은 것 */
interface Sealed {
  text: string
  unbound: boolean
}

interface SecretData {
  cipher: string
  /** id → 암호문(base64) */
  entries: Record<string, string>
  /** 버전 1에서 온 파일에만 있다. 남은 것이 없으면 [] */
  unbound?: string[]
}

const ID = /^(server|key):[\w-]{1,64}$/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export class SecretStore {
  private readonly doc: JsonDoc<SecretData>
  private readonly dir: string
  private readonly cipher: Cipher
  /** 저장돼 있지만 풀지 못한 것. "저장 안 됨"으로 본다 */
  private readonly unreadable = new Set<string>()
  /** 바꾸는 일은 차례대로. 앞의 저장을 덮지 않게 */
  private readonly queue = new Queue()

  constructor(dir: string, cipher: Cipher, write?: WriteText) {
    this.dir = dir
    this.cipher = cipher
    this.doc = new JsonDoc<SecretData>({
      path: join(dir, 'secrets.json'),
      version: 2,
      migrations: {
        // 풀지 않고 표시만 한다. 묶는 것은 처음 꺼낼 때 (키체인 창이 켤 때 뜨지 않게)
        1: (old) => ({
          ...old,
          unbound: isRecord(old['entries']) ? Object.keys(old['entries']) : []
        })
      },
      // 다른 방식으로 암호화한 파일은 옛 모양 그대로 둔다
      keep: (data) => data.cipher !== cipher.kind && Object.keys(data.entries).length > 0,
      parse: (raw) => {
        const entries = raw['entries']
        // 종류를 적기 전의 파일은 키체인으로 본다
        const kind = raw['cipher'] ?? 'safeStorage'
        if (!isRecord(entries) || typeof kind !== 'string') return null
        const valid = Object.entries(entries).every(
          ([id, value]) => ID.test(id) && typeof value === 'string' && BASE64.test(value)
        )
        if (!valid) return null
        const data: SecretData = { cipher: kind, entries: entries as Record<string, string> }
        const unbound = raw['unbound']
        if (Array.isArray(unbound)) data.unbound = unbound.filter((id): id is string => typeof id === 'string')
        return data
      },
      serialize: (data) => data,
      fallback: () => ({ cipher: cipher.kind, entries: {} }),
      startNote: '저장한 비밀번호 없이 시작해요',
      write
    })
  }

  load(report: Report): void {
    this.doc.load(report)
    if (this.doc.state === 'loaded') this.dropOldBackups()
    if (this.foreign) {
      report({
        title: 'secrets.json은 다른 방식으로 암호화한 파일이에요',
        body: `시험용으로 켠 앱과 평소 앱의 비밀값은 섞어 쓰지 않아요. 풀지도 덮어쓰지도 않아요 · ${join(this.dir, this.doc.name)}`
      })
    }
  }

  private get foreign(): boolean {
    const { cipher, entries } = this.doc.data
    return cipher !== this.cipher.kind && Object.keys(entries).length > 0
  }

  /** 읽지 못했거나 다른 방식이라, 무엇이 있는지 모르고 바꾸지도 못한다 */
  get locked(): boolean {
    return this.doc.state === 'blocked' || this.foreign
  }

  private assertOpen(): void {
    if (this.locked) throw Object.assign(new Error('secrets.json을 바꿀 수 없어요'), { code: 'EBLOCKED' })
  }

  has(id: SecretId): boolean {
    return !this.foreign && Object.hasOwn(this.doc.data.entries, id) && !this.unreadable.has(id)
  }

  /** 파일에 있는 것 전부. 주인 없는 것과 풀지 못한 것도 */
  ids(): SecretId[] {
    return this.locked ? [] : (Object.keys(this.doc.data.entries) as SecretId[])
  }

  /** 옮겨 둔 파일. [모두 지우기]에서만 지운다 */
  copies(): string[] {
    return this.doc.movedCopies()
  }

  async available(): Promise<boolean> {
    try {
      return await this.cipher.available()
    } catch {
      return false
    }
  }

  set(id: KeySecretId, passphrase: string): Promise<void> {
    return this.queue.run(() => this.put(id, bindPassphrase(id, passphrase)))
  }

  setPassword(id: ServerSecretId, password: string, to: Place): Promise<void> {
    return this.queue.run(() => this.put(id, bindPassword(password, to)))
  }

  /** main 안에서만 쓴다. 화면으로 돌려주는 길은 없다. 풀지 못했거나 그 키의 것이 아니면 undefined */
  get(id: KeySecretId): Promise<string | undefined> {
    return this.read(id, KEY_HEAD, (text) => passphraseFor(text, id), (old) => bindPassphrase(id, old))
  }

  /** 그 곳에 저장한 비밀번호. 다른 곳과 묶인 것은 없는 것으로 본다 */
  getPassword(id: ServerSecretId, to: Place): Promise<string | undefined> {
    return this.read(id, BOUND, (text) => passwordFor(text, to), (old) => bindPassword(old, to))
  }

  /**
   * 머리가 없는 글은 버전 1에서 온 자리의 것만 받고, 지금의 자리와 묶어 다시 쓴다.
   * 다시 쓰지 못해도 그 값은 준다
   */
  private async read(
    id: SecretId,
    head: string,
    unpack: (text: string) => string | undefined,
    bind: (old: string) => string
  ): Promise<string | undefined> {
    if (!this.has(id)) return undefined
    const sealed = this.doc.data.entries[id]!
    // 암호문과 같은 때에 본다. 푸는 사이에 다른 부름이 묶으면 이 옛 글의 자리가 unbound에서 빠진다
    const unbound = this.doc.data.unbound?.includes(id) ?? false
    let text: string | undefined
    try {
      text = await this.cipher.decrypt(Buffer.from(sealed, 'base64'))
    } catch {
      // 아래에서 못 쓰는 것으로 친다
    }
    const old = text !== undefined && ![BOUND, KEY_HEAD].some((h) => text.startsWith(h)) && unbound
    const value = text === undefined ? undefined : old ? text : text.startsWith(head) ? unpack(text) : undefined
    if (value === undefined) {
      // 그사이 새로 저장했으면 새것은 못 쓰는 것이 아니다
      if (this.doc.data.entries[id] === sealed) this.unreadable.add(id)
    } else if (old) {
      await this.queue
        .run(async () => {
          // 그사이 바뀌었으면 새것을 덮지 않는다
          if (this.doc.data.entries[id] === sealed) await this.put(id, bind(value))
        })
        .catch(() => {})
    }
    return value
  }

  private async put(id: SecretId, text: string): Promise<void> {
    this.assertOpen()
    if (!(await this.available())) throw new NoEncryption()
    let sealed: string
    try {
      sealed = (await this.cipher.encrypt(text)).toString('base64')
    } catch {
      // 오류 글에 값이 섞이지 않게 새로 던진다
      throw new NoEncryption()
    }
    await this.save({ ...this.doc.data.entries, [id]: sealed }, this.without([id]))
    this.unreadable.delete(id)
  }

  /** 암호문 그대로. 지웠다가 되돌릴 때 풀지 않는다 */
  sealed(id: SecretId): Sealed | undefined {
    const text = this.locked ? undefined : this.doc.data.entries[id]
    return text === undefined ? undefined : { text, unbound: this.doc.data.unbound?.includes(id) ?? false }
  }

  restore(id: SecretId, { text, unbound }: Sealed): Promise<void> {
    return this.queue.run(async () => {
      this.assertOpen()
      const left = this.without([id])
      await this.save({ ...this.doc.data.entries, [id]: text }, unbound ? [...(left ?? []), id] : left)
    })
  }

  /** 옮겨 둔 파일은 남긴다. 알려 준 파일이 말없이 사라지면 안 된다 */
  remove(ids: SecretId[]): Promise<void> {
    return this.queue.run(async () => {
      this.assertOpen()
      if (ids.some((id) => Object.hasOwn(this.doc.data.entries, id))) {
        const entries = Object.fromEntries(
          Object.entries(this.doc.data.entries).filter(([id]) => !(ids as string[]).includes(id))
        )
        await this.save(entries, this.without(ids))
      }
      this.purge((name) => name.endsWith('.backup') || name.includes('.tmp'))
    })
  }

  clear(): Promise<void> {
    return this.queue.run(async () => {
      this.assertOpen()
      if (Object.keys(this.doc.data.entries).length > 0) await this.save({}, this.without(this.doc.data.unbound ?? []))
      this.unreadable.clear()
      // 옮겨 둔 파일, 백업, 임시 파일까지
      this.purge(() => true)
    })
  }

  private without(ids: string[]): string[] | undefined {
    return this.doc.data.unbound?.filter((id) => !ids.includes(id))
  }

  private async save(entries: Record<string, string>, unbound: string[] | undefined): Promise<void> {
    await this.doc.save({ cipher: this.cipher.kind, entries, ...(unbound && { unbound }) })
    this.dropOldBackups()
  }

  /** 버전 1의 백업에는 묶이지 않은 비밀값이 남는다. 서버 비밀번호와 키 암호가 모두 묶였으면 지운다 */
  private dropOldBackups(): void {
    const { entries, unbound } = this.doc.data
    if (!unbound || unbound.some((id) => Object.hasOwn(entries, id))) return
    try {
      this.purge((name) => new RegExp(`^${this.doc.name}\\.v1(-[\\d-]+)?\\.backup$`).test(name))
    } catch {
      // 못 지운 것은 다음에 켤 때 다시 지운다
    }
  }

  /** 지운 값이 사본에 남지 않게. 하나가 안 지워져도 나머지는 지우고 마지막에 던진다 */
  private purge(match: (name: string) => boolean): void {
    let failed: unknown
    for (const name of readdirSync(this.dir)) {
      if (!name.startsWith(`${this.doc.name}.`) || !match(name)) continue
      try {
        unlinkSync(join(this.dir, name))
      } catch (error) {
        failed = error
      }
    }
    if (failed) throw failed
  }
}
