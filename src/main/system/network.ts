// 이 컴퓨터의 네트워크. main에는 바뀜을 알리는 이벤트가 없어서 물어본다
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
// 통째로 가져온다. 시험에서는 Electron이 없어도 아래의 주소 판정을 불러올 수 있어야 한다
import * as electron from 'electron'
import { isTailscaleName } from '../../shared/rules/serverRules'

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

/** Tailscale이 나눠 주는 주소(100.64.0.0/10, fd7a:115c:a1e0::/48)를 가진 인터페이스가 있으면 켜진 것이다 */
export const hasTailscale = (interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): boolean =>
  Object.values(interfaces).some((list) => list?.some(({ internal, address }) => !internal && isTailscaleName(address)))

/** 프로그램을 부르지 않고 본다 */
export const tailscaleUp = (): boolean => hasTailscale(networkInterfaces())
