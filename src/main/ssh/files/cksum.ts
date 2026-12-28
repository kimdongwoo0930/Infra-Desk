// POSIX cksum의 값("CRC 크기"). 서버에서 `cksum < 파일`이 찍는 것과 같아야 한다. 같은지 보는 데만 쓴다
import { cksumPieceBytes } from '../../config/serverFiles'

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24
  for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1
  return crc >>> 0
})

const add = (crc: number, byte: number): number => ((crc << 8) ^ TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0

function through(crc: number, bytes: Buffer, from: number, to: number): number {
  for (let at = from; at < to; at++) crc = add(crc, bytes[at]!)
  return crc
}

/** 뒤에 길이를 낮은 자리부터 붙인다 */
function finish(crc: number, length: number): string {
  for (let left = length; left > 0; left = Math.floor(left / 256)) crc = add(crc, left % 256)
  return `${~crc >>> 0} ${length}`
}

export const cksum = (bytes: Buffer): string => finish(through(0, bytes, 0, bytes.length), bytes.length)

/** cksum과 같은 값. 큰 것은 piece byte씩 셈하고 사이에 쉰다(100MB를 한 번에 하면 main이 1초 멈춘다) */
export async function cksumInPieces(bytes: Buffer, piece = cksumPieceBytes): Promise<string> {
  let crc = 0
  for (let at = 0; at < bytes.length; at += piece) {
    if (at > 0) await new Promise((resolve) => setImmediate(resolve))
    crc = through(crc, bytes, at, Math.min(bytes.length, at + piece))
  }
  return finish(crc, bytes.length)
}
