// 이 PC 파일의 앞부분의 SHA-256. 조각으로 흘려 읽어 main을 붙잡지 않는다
import { createHash } from 'node:crypto'

const CHUNK = 1024 * 1024

/** read는 position부터 length까지 읽고 읽은 수를 돌려준다. 그만큼 없으면 undefined */
export async function headHash(read: (buffer: Buffer, length: number, position: number) => Promise<number>, length: number, signal: AbortSignal): Promise<string | undefined> {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK, length))
  for (let at = 0; at < length; ) {
    if (signal.aborted) return undefined
    const got = await read(buffer, Math.min(buffer.length, length - at), at)
    if (got === 0) return undefined
    hash.update(buffer.subarray(0, got))
    at += got
  }
  return hash.digest('hex')
}
