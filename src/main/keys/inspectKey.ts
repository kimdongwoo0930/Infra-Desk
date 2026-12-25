// 키 파일을 검사한다. 내용은 검사하는 동안 메모리에만 두고 저장하거나 기록하지 않는다
import { createHash, createPrivateKey } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import ssh2 from 'ssh2'
import type { KeyInspection } from '../../shared/models/keys'
import type { Result } from '../../shared/models/result'
import { fail, type Failure } from '../../shared/serverRules'
import { expandPath, inside, tildify } from '../paths'
import { platform } from '../platform'
import { errorCode } from '../store/jsonDoc'

/** 개인 키는 커도 몇십 KB다 */
export const KEY_FILE_MAX = 128 * 1024

export interface Inspected extends KeyInspection {
  /** 지금 파일이 있는 절대 경로 */
  absolute: string
  /** 검사한 파일. 바꾸기 전에 같은지 본다 */
  dev: number
  ino: number
}

type Format = KeyInspection['format']

const NOT_KEY = 'SSH 개인 키 파일이 아니에요'
const CONVERT = 'OpenSSH 형식으로 바꿔주세요 (ssh-keygen -p -f 파일)'

/** SSH 선 형식: 길이 4바이트 + 내용 */
function reader(data: Buffer) {
  let at = 0
  return {
    uint32(): number {
      const value = data.readUInt32BE(at)
      at += 4
      return value
    },
    bytes(): Buffer {
      const length = this.uint32()
      if (at + length > data.length) throw new RangeError('short')
      const value = data.subarray(at, at + length)
      at += length
      return value
    }
  }
}

/** 공개 키 덩어리에서 종류 이름을 만든다 */
function typeOf(blob: Buffer): string {
  const read = reader(blob)
  const name = read.bytes().toString('ascii')
  if (name === 'ssh-ed25519') return 'ED25519'
  if (name.startsWith('ecdsa-sha2-nistp')) return `ECDSA ${name.slice('ecdsa-sha2-nistp'.length)}`
  if (name === 'ssh-dss') return 'DSA'
  if (name === 'ssh-rsa') {
    read.bytes() // 지수
    let modulus = read.bytes()
    while (modulus.length > 0 && modulus[0] === 0) modulus = modulus.subarray(1)
    return `RSA ${modulus.length * 8}`
  }
  throw new Error('unknown type')
}

const fingerprintOf = (blob: Buffer): string =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`

/** OpenSSH 형식은 암호가 걸려도 앞부분에 공개 키가 그대로 있다 */
function openSshHeader(text: string): { encrypted: boolean; blob: Buffer } {
  const body = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(text)
  const data = Buffer.from((body?.[1] ?? '').replace(/\s+/g, ''), 'base64')
  const magic = 'openssh-key-v1\0'
  if (data.subarray(0, magic.length).toString('ascii') !== magic) throw new Error('magic')
  const read = reader(data.subarray(magic.length))
  const cipher = read.bytes().toString('ascii')
  read.bytes() // kdf 이름
  read.bytes() // kdf 값
  if (read.uint32() < 1) throw new Error('empty')
  return { encrypted: cipher !== 'none', blob: Buffer.from(read.bytes()) }
}

/** PPK는 공개 키 줄이 암호와 상관없이 그대로 있다 */
function ppkHeader(text: string): { encrypted: boolean; blob: Buffer } {
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex((line) => line.startsWith('Public-Lines:'))
  const count = Number(lines[at]?.split(':')[1])
  if (at < 0 || !Number.isInteger(count)) throw new Error('ppk')
  return {
    encrypted: /^Encryption: (?!none)/m.test(text),
    blob: Buffer.from(lines.slice(at + 1, at + 1 + count).join(''), 'base64')
  }
}

function formatOf(text: string): Format | Failure {
  const start = text.trimStart()
  if (/^(ssh-|ecdsa-|sk-)\S+ [A-Za-z0-9+/]/.test(start) || start.startsWith('---- BEGIN SSH2 PUBLIC KEY')) {
    return fail('public-key', '공개 키(.pub)예요. 짝이 되는 개인 키 파일을 골라주세요')
  }
  if (start.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----')) return 'openssh'
  if (/^-----BEGIN (RSA|DSA|EC) PRIVATE KEY-----/.test(start)) return 'pem'
  if (/^PuTTY-User-Key-File-2: ssh-(rsa|dss)/.test(start)) return 'ppk'
  if (start.startsWith('PuTTY-User-Key-File-')) {
    return fail('unsupported', '읽지 못하는 PuTTY 키예요. PuTTYgen의 Conversions → Export OpenSSH key로 바꿔주세요')
  }
  if (/^-----BEGIN (ENCRYPTED )?PRIVATE KEY-----/.test(start)) {
    return fail('unsupported', `지원하지 않는 키 형식이에요. ${CONVERT}`)
  }
  return fail('not-a-key', NOT_KEY)
}

interface Contents {
  format: Format
  encrypted: boolean
  type: string
  fingerprint: string
}

/** PEM으로는 열리는데 ssh2가 못 읽는 키 (곡선을 이름 없이 적은 ECDSA 등) */
function opensAsPem(data: Buffer, passphrase?: string): boolean {
  try {
    createPrivateKey({ key: data, passphrase })
    return true
  } catch {
    return false
  }
}

/** passphrase를 주면 진짜로 풀어서 맞는지 확인한다 */
function readContents(data: Buffer, passphrase?: string): Result<Contents> {
  const text = data.toString('utf8')
  const format = formatOf(text)
  if (typeof format !== 'string') return format

  let header: { encrypted: boolean; blob: Buffer | null }
  try {
    header =
      format === 'openssh'
        ? openSshHeader(text)
        : format === 'ppk'
          ? ppkHeader(text)
          : { encrypted: /^Proc-Type: 4,ENCRYPTED/m.test(text), blob: null }
  } catch {
    return fail('not-a-key', NOT_KEY)
  }

  let blob = header.blob
  if (!header.encrypted || passphrase) {
    const parsed = ssh2.utils.parseKey(data, header.encrypted ? passphrase : undefined)
    const key = Array.isArray(parsed) ? parsed[0] : parsed
    if (!key || key instanceof Error) {
      const message = key instanceof Error ? key.message : ''
      if (/unsupported/i.test(message)) return fail('unsupported', `지원하지 않는 방식의 키예요. ${CONVERT}`)
      if (format === 'pem' && opensAsPem(data, header.encrypted ? passphrase : undefined)) {
        return fail('unsupported', `지원하지 않는 방식의 키예요. ${CONVERT}`)
      }
      return header.encrypted
        ? fail('wrong-passphrase', '키 암호가 맞지 않아요')
        : fail('not-a-key', '읽지 못하는 키예요. 파일이 깨졌을 수 있어요')
    }
    blob = key.getPublicSSH()
  }

  try {
    const type = blob ? typeOf(blob) : (/BEGIN (RSA|DSA|EC) /.exec(text)?.[1] ?? '').replace('EC', 'ECDSA')
    return {
      ok: true,
      value: { format, encrypted: header.encrypted, type, fingerprint: blob ? fingerprintOf(blob) : '' }
    }
  } catch {
    return fail('not-a-key', NOT_KEY)
  }
}

/** 보통 파일만, 크기를 정해 두고 읽는다. 링크는 따라가서 읽는다 */
async function readKeyFile(path: string): Promise<Result<{ data: Buffer; mode: number; link: boolean; dev: number; ino: number }>> {
  try {
    const link = (await lstat(path)).isSymbolicLink()
    // 파이프 같은 것은 열기 전에 거른다
    if (!(await stat(path)).isFile()) return fail('not-a-file', '파일이 아니에요')
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile()) return fail('not-a-file', '파일이 아니에요')
      if (info.size > KEY_FILE_MAX) return fail('too-big', '키 파일이라기에는 너무 커요')
      const data = Buffer.alloc(info.size)
      await handle.read(data, 0, info.size, 0)
      return { ok: true, value: { data, mode: info.mode & 0o777, link, dev: info.dev, ino: info.ino } }
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return fail('not-found', '키 파일이 없어요')
    return fail('unreadable', '키 파일을 읽을 권한이 없어요')
  }
}

/** 폴더 링크를 따라간 자리로 본다. 다운로드 폴더 안의 링크 폴더로 밖의 파일을 옮기지 않게 */
async function inDownloads(absolute: string, downloads: string): Promise<boolean> {
  const { path: paths } = platform()
  try {
    const parent = await realpath(paths.dirname(absolute))
    return inside(paths.join(parent, paths.basename(absolute)), await realpath(downloads)) !== null
  } catch {
    return inside(absolute, downloads) !== null
  }
}

export async function inspectKey(path: string, home: string, passphrase?: string): Promise<Result<Inspected>> {
  const absolute = expandPath(path.trim(), home)
  if (!absolute) {
    const start = platform().os === 'windows' ? 'C:\\ 같은 드라이브' : '/'
    return fail('not-found', `~/ 또는 ${start}로 시작하는 경로를 넣어주세요`)
  }
  const file = await readKeyFile(absolute)
  if (!file.ok) return file
  const { data, mode, link, dev, ino } = file.value
  const { hasFileModes, path: paths } = platform()
  try {
    const contents = readContents(data, passphrase)
    if (!contents.ok) return contents
    return {
      ok: true,
      value: {
        ...contents.value,
        absolute,
        dev,
        ino,
        path: tildify(absolute, home),
        mode: hasFileModes ? mode.toString(8).padStart(3, '0') : null,
        tooOpen: hasFileModes && (mode & 0o077) !== 0,
        inDownloads: await inDownloads(absolute, paths.join(home, 'Downloads')),
        link
      }
    }
  } finally {
    data.fill(0)
  }
}

export interface LoadedKey {
  key: ssh2.ParsedKey
  fingerprint: string
}

/**
 * 로그인에 쓸 개인 키를 읽는다. 읽은 버퍼는 바로 지운다. 돌려준 키는 부른 쪽이 로그인하고 버린다.
 * 암호가 걸렸는데 안 주면 'passphrase-required'
 */
export async function loadKey(path: string, home: string, passphrase?: string): Promise<Result<LoadedKey>> {
  const absolute = expandPath(path.trim(), home)
  if (!absolute) return fail('not-found', '키 파일이 없어요')
  const file = await readKeyFile(absolute)
  if (!file.ok) return file
  const { data } = file.value
  try {
    const contents = readContents(data, passphrase)
    if (!contents.ok) return contents
    const { encrypted, fingerprint } = contents.value
    if (encrypted && !passphrase) return fail('passphrase-required', '키 암호가 필요해요')
    const parsed = ssh2.utils.parseKey(data, encrypted ? passphrase : undefined)
    const key = Array.isArray(parsed) ? parsed[0] : parsed
    if (!key || key instanceof Error) return fail('not-a-key', '읽지 못하는 키예요. 파일이 깨졌을 수 있어요')
    return { ok: true, value: { key, fingerprint: fingerprint || fingerprintOf(key.getPublicSSH()) } }
  } finally {
    data.fill(0)
  }
}
