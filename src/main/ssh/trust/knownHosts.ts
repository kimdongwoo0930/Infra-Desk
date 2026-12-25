// ~/.ssh/known_hosts를 읽어 적은 주소와 포트의 줄을 고른다. 읽기만 하고 쓰지 않는다
import { createHmac } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { keyNameOf } from './hostKey'

export interface KnownEntry {
  /** 파일의 몇 번째 줄인지 */
  line: number
  revoked: boolean
  /** 키 이름 (ssh-ed25519, ssh-rsa …) */
  name: string
  blob: Buffer
}

/** known_hosts에 적히는 이름. OpenSSH처럼 소문자로, 22번이 아니면 [주소]:포트 */
export function knownHostName(host: string, port: number): string {
  const name = host.replace(/^\[(.*)\]$/, '$1').toLowerCase()
  return port === 22 ? name : `[${name}]:${port}`
}

/** `*`와 `?`만 있는 무늬. 정규식으로 바꾸지 않아 긴 줄에도 느려지지 않는다 */
function wildcard(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let star = -1
  let resume = 0
  while (t < text.length) {
    if (pattern[p] === '*') {
      star = p++
      resume = t
    } else if (pattern[p] === '?' || pattern[p] === text[t]) {
      p++
      t++
    } else if (star >= 0) {
      p = star + 1
      t = ++resume
    } else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}

function hostsMatch(hosts: string, name: string): boolean {
  if (hosts.startsWith('|')) {
    const [, version, salt, hash, rest] = hosts.split('|')
    if (version !== '1' || !salt || !hash || rest !== undefined) return false
    return createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest('base64') === hash
  }
  let matched = false
  for (const raw of hosts.split(',')) {
    const negated = raw.startsWith('!')
    if (!wildcard((negated ? raw.slice(1) : raw).toLowerCase(), name)) continue
    // 빼기(!)에 하나라도 맞으면 그 줄은 이 주소의 것이 아니다
    if (negated) return false
    matched = true
  }
  return matched
}

/** 이 주소의 줄이면 돌려준다. 주석, 깨진 줄, @cert-authority는 버린다 */
export function parseKnownLine(text: string, line: number, host: string, port: number): KnownEntry | undefined {
  const words = text.trim().split(/[ \t]+/)
  if (!words[0] || words[0].startsWith('#')) return undefined
  let revoked = false
  if (words[0].startsWith('@')) {
    // 인증 기관(@cert-authority)과 모르는 표시가 붙은 줄은 쓰지 않는다
    if (words.shift() !== '@revoked') return undefined
    revoked = true
  }
  const [hosts, name, base64] = words
  if (!hosts || !name || !base64) return undefined
  // 취소한 키는 포트를 붙이지 않은 이름으로 적혀 있어도 막는다
  const here = hostsMatch(hosts, knownHostName(host, port)) || (revoked && hostsMatch(hosts, knownHostName(host, 22)))
  if (!here) return undefined
  const blob = Buffer.from(base64, 'base64')
  return keyNameOf(blob) === name ? { line, revoked, name, blob } : undefined
}

/** 파일이 없거나 못 읽으면 빈 목록. 큰 파일도 한 줄씩 읽는다. 취소되면 던진다 */
export async function readKnownHosts(path: string, host: string, port: number, signal: AbortSignal): Promise<KnownEntry[]> {
  const found: KnownEntry[] = []
  try {
    // 파이프나 장치 파일은 읽다가 끝나지 않을 수 있다
    if (!(await stat(path)).isFile()) return found
    const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8', signal }), crlfDelay: Infinity })
    let line = 0
    for await (const text of lines) {
      const entry = parseKnownLine(text, ++line, host, port)
      if (entry) found.push(entry)
    }
  } catch {
    signal.throwIfAborted()
  }
  signal.throwIfAborted()
  return found
}
