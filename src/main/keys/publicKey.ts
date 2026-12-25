// agent에서 키 하나를 고를 때 읽는 공개키 파일. 개인 키는 받지 않는다
import { constants } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import ssh2 from 'ssh2'
import type { Result } from '../../shared/models/result'
import { fail } from '../../shared/rules/serverRules'
import { publicKeyFileMaxBytes } from '../config/keys'
import { errorCode } from '../store/jsonDoc'
import { expandPath } from '../system/paths'

const NOT_PUBLIC = () => fail('not-public-key', '공개키 파일이 아니에요')

/** 보통 파일만, 상한까지만 읽는다. blob은 agent의 키와 비교하는 값 */
export async function readPublicKey(written: string, home: string): Promise<Result<Buffer>> {
  const path = expandPath(written, home)
  if (!path) return fail('not-found', '공개키 파일이 없어요')
  try {
    // 파이프는 여는 것부터 멈춘다
    if (!(await stat(path)).isFile()) return NOT_PUBLIC()
    const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      if (!(await handle.stat()).isFile()) return NOT_PUBLIC()
      const buffer = Buffer.alloc(publicKeyFileMaxBytes + 1)
      let length = 0
      for (let got = -1; got !== 0 && length < buffer.length; length += got) got = (await handle.read(buffer, length, buffer.length - length)).bytesRead
      if (length > publicKeyFileMaxBytes) return NOT_PUBLIC()
      const text = buffer.toString('utf8', 0, length).trim()
      buffer.fill(0)
      // 개인 키를 적었으면 내용을 풀어 보지 않는다
      if (text.includes('PRIVATE KEY')) return NOT_PUBLIC()
      const parsed = ssh2.utils.parseKey(text)
      const key = Array.isArray(parsed) ? parsed[0] : parsed
      if (!key || key instanceof Error || key.isPrivateKey()) return NOT_PUBLIC()
      return { ok: true, value: key.getPublicSSH() }
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = errorCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? fail('not-found', '공개키 파일이 없어요') : fail('unreadable', '공개키 파일을 읽지 못했어요')
  }
}
