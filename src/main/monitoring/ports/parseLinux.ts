// commands/monitoring/linux의 열린 포트 글을 읽는다
import { shown } from '../../../shared/rules/text'
import { portsMax, programNameMaxChars } from '../../config/monitoring'
import { unitOf } from '../programs/unit'
import { body, count } from '../sample'
import { hexAddress } from './address'
import type { Listening, Program } from './socket'

export interface PortList {
  sockets: Listening[]
  users: Map<number, string>
  /** 로그인한 계정의 uid */
  self?: number
  bootId?: string
  /** 상한까지만 읽었다 */
  capped: boolean
}

export function parseList(stdout: string): PortList | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const list: PortList = { sockets: [], users: new Map(), capped: false }
  for (const line of text.split('\n')) {
    const [kind, a, b, c] = line.split(' ')
    if (kind === 's') {
      const [hex = '', port = ''] = (a ?? '').split(':')
      const address = hexAddress(hex)
      const uid = count(b)
      const inode = count(c)
      if (!address || !/^[0-9A-Fa-f]{4}$/.test(port) || uid === undefined || inode === undefined) continue
      // 글이 tcp와 tcp6를 portsMax씩 읽는다. 더 보낸 서버의 것은 받지 않는다
      if (list.sockets.length >= portsMax * 2) {
        list.capped = true
        continue
      }
      list.sockets.push({ address, port: parseInt(port, 16), uid, inode })
    } else if (kind === 'u') {
      const uid = count(a)
      const name = shown(b ?? '', programNameMaxChars)
      if (uid !== undefined && name && !list.users.has(uid)) list.users.set(uid, name)
    } else if (kind === 'self') list.self = count(a)
    else if (kind === 'boot') list.bootId = shown(a ?? '', programNameMaxChars)
    else if (kind === 'more') list.capped = true
  }
  return list
}

/** inode → 프로그램. 못 읽었으면 undefined(못 찾은 것과 다르다) */
export function parseNames(stdout: string): Map<number, Program> | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const found = new Map<number, { name: string; pid: number }>()
  const units = new Map<number, string>()
  for (const line of text.split('\n')) {
    const [kind, a, ...rest] = line.split(' ')
    if (kind === 'p') {
      const inode = count(a)
      const pid = count(rest[0])
      const name = shown(rest.slice(1).join(' ').trim(), programNameMaxChars)
      if (inode !== undefined && pid !== undefined && name) found.set(inode, { name, pid })
    } else if (kind === 'g') {
      const pid = count(a)
      const unit = unitOf(rest.join(' '))
      if (pid !== undefined && unit) units.set(pid, unit)
    }
  }
  return new Map([...found].map(([inode, { name, pid }]) => [inode, { name, ...(units.has(pid) && { unit: units.get(pid)! }) }]))
}
