// secrets.json: 서버 비밀번호와 저장을 고른 키 암호를 암호화해서. 평문은 쓰지 않는다
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, JsonDoc, type Report, type WriteText } from './jsonDoc'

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

export type SecretId = `server:${string}` | `key:${string}`

interface SecretData {
  cipher: string
  /** id → 암호문(base64) */
  entries: Record<string, string>
}

const ID = /^(server|key):[\w-]{1,64}$/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

export class SecretStore {
  private readonly doc: JsonDoc<SecretData>
  private readonly dir: string
  private readonly cipher: Cipher
  /** 저장돼 있지만 풀지 못한 것. "저장 안 됨"으로 본다 */
  private readonly unreadable = new Set<string>()

  constructor(dir: string, cipher: Cipher, write?: WriteText) {
    this.dir = dir
    this.cipher = cipher
    this.doc = new JsonDoc<SecretData>({
      path: join(dir, 'secrets.json'),
      version: 1,
      parse: (raw) => {
        const entries = raw['entries']
        // 종류를 적기 전의 파일은 키체인으로 본다
        const kind = raw['cipher'] ?? 'safeStorage'
        if (!isRecord(entries) || typeof kind !== 'string') return null
        const valid = Object.entries(entries).every(
          ([id, value]) => ID.test(id) && typeof value === 'string' && BASE64.test(value)
        )
        return valid ? { cipher: kind, entries: entries as Record<string, string> } : null
      },
      serialize: (data) => data,
      fallback: () => ({ cipher: cipher.kind, entries: {} }),
      startNote: '저장한 비밀번호 없이 시작해요',
      write
    })
  }

  load(report: Report): void {
    this.doc.load(report)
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

  async set(id: SecretId, value: string): Promise<void> {
    this.assertOpen()
    if (!(await this.available())) throw new NoEncryption()
    let sealed: string
    try {
      sealed = (await this.cipher.encrypt(value)).toString('base64')
    } catch {
      // 오류 글에 값이 섞이지 않게 새로 던진다
      throw new NoEncryption()
    }
    await this.doc.save({ cipher: this.cipher.kind, entries: { ...this.doc.data.entries, [id]: sealed } })
    this.unreadable.delete(id)
  }

  /** main 안에서만 쓴다. 화면으로 돌려주는 길은 없다. 풀지 못하면 undefined */
  async get(id: SecretId): Promise<string | undefined> {
    if (!this.has(id)) return undefined
    try {
      return await this.cipher.decrypt(Buffer.from(this.doc.data.entries[id]!, 'base64'))
    } catch {
      this.unreadable.add(id)
      return undefined
    }
  }

  /** 암호문 그대로. 지웠다가 되돌릴 때 풀지 않는다 */
  sealed(id: SecretId): string | undefined {
    return this.locked ? undefined : this.doc.data.entries[id]
  }

  async restore(id: SecretId, sealed: string): Promise<void> {
    this.assertOpen()
    await this.doc.save({ cipher: this.cipher.kind, entries: { ...this.doc.data.entries, [id]: sealed } })
  }

  /** 옮겨 둔 파일은 남긴다. 알려 준 파일이 말없이 사라지면 안 된다 */
  async remove(ids: SecretId[]): Promise<void> {
    this.assertOpen()
    if (ids.some((id) => Object.hasOwn(this.doc.data.entries, id))) {
      const entries = Object.fromEntries(
        Object.entries(this.doc.data.entries).filter(([id]) => !(ids as string[]).includes(id))
      )
      await this.doc.save({ cipher: this.cipher.kind, entries })
    }
    this.purge((name) => name.endsWith('.backup') || name.includes('.tmp'))
  }

  async clear(): Promise<void> {
    this.assertOpen()
    if (Object.keys(this.doc.data.entries).length > 0) {
      await this.doc.save({ cipher: this.cipher.kind, entries: {} })
    }
    this.unreadable.clear()
    // 옮겨 둔 파일, 백업, 임시 파일까지
    this.purge(() => true)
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
