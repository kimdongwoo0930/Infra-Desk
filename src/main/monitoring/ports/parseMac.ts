// netstat -anv와 ps의 글. netstat의 칸은 버전마다 달라서 머리줄을 보고 pid의 자리를 찾는다
import { shown } from '../../../shared/rules/text'
import { portsMax, programNameMaxChars } from '../../config/monitoring'
import { body, count, sections } from '../sample'
import type { PortList } from './parseLinux'
import type { Program } from './socket'

/** 머리줄의 "(state)" 뒤 칸 가운데 pid가 든 것의 자리. 모르는 모양이면 pid 없이 포트만 */
function pidColumn(header: string): { skip: number; named: boolean } | undefined {
  const names = header.slice(header.indexOf('(state)') + '(state)'.length).trim().split(/\s+/)
  // 새 것은 "process:pid"(이름에 빈칸이 있을 수 있다), 예전 것은 "pid"
  const named = names.indexOf('process:pid')
  if (named >= 0) return { skip: named, named: true }
  const plain = names.indexOf('pid')
  return plain >= 0 ? { skip: plain, named: false } : undefined
}

export function parseMacPorts(stdout: string): { list: PortList; programs: Map<number, Program> } | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const part = sections(text, ['net', 'ps'])
  const lines = (part.get('net') ?? '').split('\n')
  const header = lines.find((line) => line.includes('(state)'))
  if (!header) return undefined
  const column = pidColumn(header)

  const list: PortList = { sockets: [], users: new Map(), capped: false }
  const programs = new Map<number, Program>()
  const owners = new Map<number, number>()
  for (const line of (part.get('ps') ?? '').split('\n')) {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line)
    const pid = count(found?.[1])
    const uid = count(found?.[2])
    const name = shown(found?.[4]?.trim() ?? '', programNameMaxChars)
    if (pid === undefined || uid === undefined || !name) continue
    programs.set(pid, { name })
    owners.set(pid, uid)
    const user = shown(found![3]!, programNameMaxChars)
    if (user) list.users.set(uid, user)
  }

  for (const line of lines) {
    const found = /^tcp\S*\s+\d+\s+\d+\s+(\S+)\s+\S+\s+LISTEN\s+(.*)$/.exec(line)
    if (!found) continue
    // 주소의 마지막 점 뒤가 포트. 잘려서 읽을 수 없는 줄은 버린다
    const at = /^(.+)\.(\d{1,5})$/.exec(found[1]!)
    const port = Number(at?.[2])
    if (!at || port < 1 || port > 65535) continue
    if (list.sockets.length >= portsMax) {
      list.capped = true
      break
    }
    let pid: number | undefined
    if (column) {
      const rest = found[2]!.replace(new RegExp(`^(?:\\S+\\s+){${column.skip}}`), '')
      // 이름 뒤에 state(16진수)가 온다
      pid = count(column.named ? /:(\d+)\s+[0-9a-f]{5}\b/.exec(rest)?.[1] : /^(\d+)\s/.exec(rest)?.[1])
    }
    const uid = pid === undefined ? undefined : owners.get(pid)
    list.sockets.push({ address: shown(at[1]!, programNameMaxChars), port, ...(pid !== undefined && { pid }), ...(uid !== undefined && { uid }) })
  }
  return { list, programs }
}
