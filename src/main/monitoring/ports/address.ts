// /proc/net/tcp의 16진수 주소. 32비트 낱말마다 byte가 뒤집혀 있다(작은 끝 서버)

/** IPv6를 줄여 적는다: 가장 긴 0 묶음을 ::로 */
function ipv6(bytes: number[]): string {
  const groups = Array.from({ length: 8 }, (_, i) => (bytes[i * 2]! << 8) | bytes[i * 2 + 1]!)
  // IPv4를 담은 주소
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return `::ffff:${bytes.slice(12).join('.')}`
  let from = -1
  let length = 1
  for (let i = 0; i < 8; i++) {
    let j = i
    while (j < 8 && groups[j] === 0) j++
    if (j - i > length) [from, length] = [i, j - i]
  }
  const text = (part: number[]): string => part.map((g) => g.toString(16)).join(':')
  return from < 0 ? text(groups) : `${text(groups.slice(0, from))}::${text(groups.slice(from + length))}`
}

/** 8자(IPv4)나 32자(IPv6). 다른 모양이면 undefined */
export function hexAddress(hex: string): string | undefined {
  if (!/^(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{32})$/.test(hex)) return undefined
  const bytes = hex.match(/.{8}/g)!.flatMap((word) => word.match(/../g)!.reverse().map((pair) => parseInt(pair, 16)))
  return bytes.length === 4 ? bytes.join('.') : ipv6(bytes)
}
