// 이 컴퓨터의 네트워크. main에는 바뀜을 알리는 이벤트가 없어서 물어본다
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
// 통째로 가져온다. 시험에서는 Electron이 없어도 아래의 주소 판정을 불러올 수 있어야 한다
import * as electron from 'electron'

/** false면 네트워크가 아예 없다. true가 인터넷이 된다는 뜻은 아니다 */
export const isOnline = (): boolean => electron.net.isOnline()

/** IPv6 주소의 앞 64비트. 뒷부분은 임시 주소라 몇 시간마다 바뀐다 */
function prefix64(address: string): string {
  const [head = '', tail] = address.toLowerCase().split('::')
  const front = head ? head.split(':') : []
  const back = tail ? tail.split(':') : []
  const zeros = Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0')
  return [...front, ...zeros, ...back].slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':')
}

/**
 * 바깥으로 나가는 주소들로 만든 글. 다른 네트워크로 옮기면 달라진다.
 * 이 컴퓨터 안의 주소와, 인터페이스마다 저절로 생기는 링크 로컬 주소는 뺀다
 */
export function addressKey(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  const addresses = Object.values(interfaces)
    .flatMap((list) => list ?? [])
    .filter(({ internal, address }) => !internal && !/^(169\.254\.|fe[89ab])/i.test(address))
    .map(({ family, address }) => (family === 'IPv6' ? prefix64(address) : address))
  return [...new Set(addresses)].sort().join(' ')
}

export const networkKey = (): string => addressKey(networkInterfaces())
