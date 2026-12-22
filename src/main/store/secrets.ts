// secrets.json: 서버 비밀번호와 저장을 고른 키 암호를 암호화해서. 평문은 쓰지 않는다
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, JsonDoc, type Report, type WriteText } from './jsonDoc'

/** 실제로는 safeStorage(OS 키체인). 테스트에서는 바꿔 끼운다 */
export interface Cipher {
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
        if (!isRecord(entries)) return null
        const valid = Object.entries(entries).every(
          ([id, value]) => ID.test(id) && typeof value === 'string' && BASE64.test(value)
        )
        return valid ? { entries: entries as Record<string, string> } : null
      },
      serialize: (data) => data,
      fallback: () => ({ entries: {} }),
      write
    })
  }

  load(report: Report): void {
    this.doc.load(report)
  }

  has(id: SecretId): boolean {
    return Object.hasOwn(this.doc.data.entries, id) && !this.unreadable.has(id)
  }

  async available(): Promise<boolean> {
    try {
      return await this.cipher.available()
    } catch {
      return false
    }
  }

  async set(id: SecretId, value: string): Promise<void> {
    if (!(await this.available())) throw new NoEncryption()
    let sealed: string
    try {
      sealed = (await this.cipher.encrypt(value)).toString('base64')
    } catch {
      // 오류 글에 값이 섞이지 않게 새로 던진다
      throw new NoEncryption()
    }
    await this.doc.save({ entries: { ...this.doc.data.entries, [id]: sealed } })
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

  async remove(ids: SecretId[]): Promise<void> {
    if (ids.some((id) => Object.hasOwn(this.doc.data.entries, id))) {
      const entries = Object.fromEntries(
        Object.entries(this.doc.data.entries).filter(([id]) => !(ids as string[]).includes(id))
      )
      await this.doc.save({ entries })
    }
    this.purgeCopies()
  }

  async clear(): Promise<void> {
    // 옮겨 둔 파일만 있어도 지운다
    if (Object.keys(this.doc.data.entries).length > 0) await this.doc.save({ entries: {} })
    this.unreadable.clear()
    this.purgeCopies()
  }

  /** 지운 값이 백업, 옮겨 둔 파일, 임시 파일에 남지 않게 */
  private purgeCopies(): void {
    for (const name of readdirSync(this.dir)) {
      if (name.startsWith(`${this.doc.name}.`)) unlinkSync(join(this.dir, name))
    }
  }
}
