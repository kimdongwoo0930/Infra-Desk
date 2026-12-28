// POSIX cksum의 값("CRC 크기"). 서버에서 `cksum < 파일`이 찍는 것과 같아야 한다. 같은지 보는 데만 쓴다
const TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24
  for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1
  return crc >>> 0
})

export function cksum(bytes: Buffer): string {
  let crc = 0
  const add = (byte: number): void => {
    crc = ((crc << 8) ^ TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0
  }
  for (let at = 0; at < bytes.length; at++) add(bytes[at]!)
  // 뒤에 길이를 낮은 자리부터 붙인다
  for (let left = bytes.length; left > 0; left = Math.floor(left / 256)) add(left % 256)
  return `${~crc >>> 0} ${bytes.length}`
}
