// 키 파일을 검사한다. 내용은 검사하는 동안 메모리에만 두고 저장하거나 기록하지 않는다
import { createHash, createPrivateKey } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import ssh2 from 'ssh2'
import type { KeyInspection } from '../../shared/models/keys'
import type { Result } from '../../shared/models/result'
import { fail, type Failure } from '../../shared/rules/serverRules'
import { expandPath, inside, tildify } from '../system/paths'
import { platform } from '../system/platform'
import { errorCode } from '../store/jsonDoc'
import { convertCommand, rewriteTodo } from '../commands/pc'
import { unlockKey } from './unlockKey'
import { kdfRoundsMax, keyFileMaxBytes } from '../config/keys'

export interface Inspected extends KeyInspection {
  /** 지금 파일이 있는 절대 경로 */
  absolute: string
  /** 검사한 파일. 바꾸기 전에 같은지 본다 */
  dev: number
  ino: number
  /** 읽은 파일의 모습(자리, 크기, 바뀐 때). 저장할 때 그대로인지 본다 */
  stamp: string
}

/** 링크를 따라간 파일의 모습. 내용을 덮어쓰면 크기나 바뀐 때가 달라진다 */
export function fileStamp({ dev, ino, size, mtimeNs, ctimeNs }: BigIntStats): string {
  return [dev, ino, size, mtimeNs, ctimeNs].join(':')
}

type Format = KeyInspection['format']

const NOT_KEY = 'SSH 개인 키 파일이 아니에요'

/** 터미널에서 바꾸면 되는 실패. short는 할 일을 뺀 까닭 */
export interface Convertible extends Failure {
  short: string
  command?: string
}

function convertible(short: string, path: string, extra?: string): Convertible {
  const command = convertCommand(path, extra)
  return { ok: false, code: 'unsupported', message: `${short}. ${rewriteTodo(command)}`, short, ...(command && { command }) }
}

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
function openSshHeader(text: string): { encrypted: boolean; rounds: number; blob: Buffer } {
  const body = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(text)
  const data = Buffer.from((body?.[1] ?? '').replace(/\s+/g, ''), 'base64')
  const magic = 'openssh-key-v1\0'
  if (data.subarray(0, magic.length).toString('ascii') !== magic) throw new Error('magic')
  const read = reader(data.subarray(magic.length))
  const cipher = read.bytes().toString('ascii')
  const kdf = read.bytes().toString('ascii')
  const options = read.bytes()
  let rounds = 0
  if (kdf === 'bcrypt') {
    // salt, 횟수
    const values = reader(options)
    values.bytes()
    rounds = values.uint32()
  }
  if (read.uint32() < 1) throw new Error('empty')
  return { encrypted: cipher !== 'none', rounds, blob: Buffer.from(read.bytes()) }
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

function formatOf(text: string, path: string): Format | Failure {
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
    return convertible('지원하지 않는 키 형식이에요', path)
  }
  return fail('not-a-key', NOT_KEY)
}

interface Contents {
  format: Format
  encrypted: boolean
  type: string
  fingerprint: string
  /** 암호가 없거나 풀었으면 */
  key?: ssh2.ParsedKey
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

const first = (parsed: ReturnType<typeof ssh2.utils.parseKey>): ssh2.ParsedKey | Error | undefined =>
  Array.isArray(parsed) ? parsed[0] : parsed

/** passphrase를 주면 진짜로 풀어서 맞는지 확인한다 */
async function readContents(data: Buffer, path: string, passphrase?: string, signal?: AbortSignal): Promise<Result<Contents>> {
  const text = data.toString('utf8')
  const format = formatOf(text, path)
  if (typeof format !== 'string') return format

  let header: { encrypted: boolean; rounds?: number; blob: Buffer | null }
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

  if (header.encrypted && (header.rounds ?? 0) > kdfRoundsMax) {
    return convertible(`이 키는 암호를 푸는 횟수(${header.rounds})가 ${kdfRoundsMax}보다 많아서 쓸 수 없어요`, path, '-a 100 ')
  }

  let blob = header.blob
  let key: ssh2.ParsedKey | undefined
  if (!header.encrypted || passphrase) {
    let message = ''
    if (header.encrypted) {
      const unlocked = await unlockKey(data, passphrase!, signal)
      if (unlocked.ok) key = unlocked.key
      else if (unlocked.reason === 'stopped') return fail('timeout', '시간 안에 키 암호를 풀지 못했어요')
      else if (unlocked.reason === 'crashed') return fail('key-check-failed', '키를 확인하지 못했어요. 다시 해 주세요')
      else message = unlocked.message
    } else {
      const parsed = first(ssh2.utils.parseKey(data))
      if (parsed instanceof Error) message = parsed.message
      else key = parsed
    }
    if (!key) {
      if (/unsupported/i.test(message)) return convertible('지원하지 않는 방식의 키예요', path)
      if (format === 'pem' && opensAsPem(data, header.encrypted ? passphrase : undefined)) {
        return convertible('지원하지 않는 방식의 키예요', path)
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
      value: { format, encrypted: header.encrypted, type, fingerprint: blob ? fingerprintOf(blob) : '', key }
    }
  } catch {
    return fail('not-a-key', NOT_KEY)
  }
}

/** 보통 파일만, 크기를 정해 두고 읽는다. 링크는 따라가서 읽는다 */
async function readKeyFile(path: string): Promise<Result<{ data: Buffer; mode: number; link: boolean; dev: number; ino: number; stamp: string }>> {
  try {
    const link = (await lstat(path)).isSymbolicLink()
    // 파이프 같은 것은 열기 전에 거른다
    if (!(await stat(path)).isFile()) return fail('not-a-file', '파일이 아니에요')
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      // 읽기 전의 모습을 적는다. 읽는 사이에 바뀌어도 나중의 비교에서 걸린다
      const stamp = fileStamp(await handle.stat({ bigint: true }))
      const info = await handle.stat()
      if (!info.isFile()) return fail('not-a-file', '파일이 아니에요')
      if (info.size > keyFileMaxBytes) return fail('too-big', '키 파일이라기에는 너무 커요')
      const data = Buffer.alloc(info.size)
      await handle.read(data, 0, info.size, 0)
      return { ok: true, value: { data, mode: info.mode & 0o777, link, dev: info.dev, ino: info.ino, stamp } }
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

export async function inspectKey(
  path: string,
  home: string,
  passphrase?: string,
  signal?: AbortSignal
): Promise<Result<Inspected>> {
  const absolute = expandPath(path.trim(), home)
  if (!absolute) {
    const start = platform().os === 'windows' ? 'C:\\ 같은 드라이브' : '/'
    return fail('not-found', `~/ 또는 ${start}로 시작하는 경로를 넣어주세요`)
  }
  const file = await readKeyFile(absolute)
  if (!file.ok) return file
  const { data, mode, link, dev, ino, stamp } = file.value
  const { hasFileModes, path: paths } = platform()
  try {
    const contents = await readContents(data, absolute, passphrase, signal)
    if (!contents.ok) return contents
    const { key: _key, ...found } = contents.value
    return {
      ok: true,
      value: {
        ...found,
        absolute,
        dev,
        ino,
        stamp,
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
  /** 읽을 때 본 권한: 다른 사용자도 읽을 수 있다 */
  tooOpen: boolean
}

/**
 * 로그인에 쓸 개인 키를 읽는다. 읽은 버퍼는 바로 지운다. 돌려준 키는 부른 쪽이 로그인하고 버린다.
 * 암호가 걸렸는데 안 주면 'passphrase-required'
 */
export async function loadKey(path: string, home: string, passphrase?: string, signal?: AbortSignal): Promise<Result<LoadedKey>> {
  const absolute = expandPath(path.trim(), home)
  if (!absolute) return fail('not-found', '키 파일이 없어요')
  const file = await readKeyFile(absolute)
  if (!file.ok) return file
  const { data, mode } = file.value
  try {
    const contents = await readContents(data, absolute, passphrase, signal)
    if (!contents.ok) return contents
    const { encrypted, fingerprint, key } = contents.value
    if (encrypted && !passphrase) return fail('passphrase-required', '키 암호가 필요해요')
    if (!key) return fail('not-a-key', '읽지 못하는 키예요. 파일이 깨졌을 수 있어요')
    return { ok: true, value: { key, fingerprint: fingerprint || fingerprintOf(key.getPublicSSH()), tooOpen: platform().hasFileModes && (mode & 0o077) !== 0 } }
  } finally {
    data.fill(0)
  }
}
