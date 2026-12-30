// commands/monitoring의 프로그램 글을 읽는다. 이름과 계정은 서버가 준 것이라 제어 문자를 빼고 자른다
import { shown } from '../../../shared/rules/text'
import { processesMax, programNameMaxChars } from '../../config/monitoring'
import { body, count, decimal } from '../sample'
import { unitOf } from './unit'

export interface RawProcess {
  pid: number
  /** 시작 시각. 같은 pid라도 다르면 다른 프로세스. 맥은 없다 */
  start: string
  name: string
  /** 메모리(byte) */
  memory: number
  /** 켜진 뒤의 CPU 틱(리눅스) */
  ticks?: number
  /** 서버 전체에서의 몫(%). 맥 */
  cpu?: number
  user?: string
}

export interface ProcessSample {
  processes: RawProcess[]
  /** 모든 코어의 CPU 시간 합(리눅스) */
  total?: number
  /** 내 계정의 것만 보인다 */
  own: boolean
}

export function parseLinuxProcesses(stdout: string): ProcessSample | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const sample: ProcessSample = { processes: [], own: false }
  let page = 4096
  for (const line of text.split('\n')) {
    const [kind, ...rest] = line.split(' ')
    if (kind === 'p') {
      const [pid, ticks, start, rss] = rest
      const id = count(pid)
      const used = count(ticks)
      const pages = count(rss)
      const name = shown(rest.slice(4).join(' ').trim(), programNameMaxChars)
      if (id && used !== undefined && pages !== undefined && name && count(start) !== undefined && sample.processes.length < processesMax)
        sample.processes.push({ pid: id, start: start!, name, ticks: used, memory: pages * page })
    } else if (kind === 'cpu') {
      // user nice system idle iowait irq softirq steal. guest는 user에 들어 있다
      const fields = rest.filter(Boolean).slice(0, 8).map(Number)
      if (fields.length >= 4 && fields.every((n) => Number.isFinite(n) && n >= 0)) sample.total = fields.reduce((a, b) => a + b, 0)
    } else if (kind === 'page') page = count(rest[0]) || page
    else if (kind === 'hidden') sample.own = true
  }
  return sample.total === undefined ? undefined : sample
}

export function parseMacProcesses(stdout: string): ProcessSample | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const sample: ProcessSample = { processes: [], own: false }
  let cores = 1
  for (const line of text.split('\n')) {
    if (line.startsWith('cores ')) {
      cores = count(line.slice(6)) || 1
      continue
    }
    const found = /^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!found || sample.processes.length >= processesMax) continue
    const [, pid, user, cpu, rss, comm] = found
    const share = decimal(cpu)
    const name = shown(comm!.trim(), programNameMaxChars)
    if (share === undefined || !name) continue
    sample.processes.push({ pid: Number(pid), start: '', name, memory: Number(rss) * 1024, cpu: share / cores, user: shown(user!, programNameMaxChars) })
  }
  return sample.processes.length ? sample : undefined
}

export interface ProcessOwner {
  user?: string
  unit?: string
}

/** pid → 계정과 유닛 */
export function parseProcessInfo(stdout: string): Map<number, ProcessOwner> | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const uids = new Map<number, number>()
  const units = new Map<number, string>()
  const users = new Map<number, string>()
  for (const line of text.split('\n')) {
    const [kind, a, ...rest] = line.split(' ')
    const id = count(a)
    if (id === undefined) continue
    if (kind === 'o') {
      const uid = count(rest[0])
      if (uid !== undefined) uids.set(id, uid)
    } else if (kind === 'g') {
      const unit = unitOf(rest.join(' '))
      if (unit) units.set(id, unit)
    } else if (kind === 'u') {
      const name = shown(rest[0] ?? '', programNameMaxChars)
      if (name && !users.has(id)) users.set(id, name)
    }
  }
  return new Map([...uids].map(([pid, uid]) => [pid, { user: users.get(uid) ?? String(uid), ...(units.has(pid) && { unit: units.get(pid)! }) }]))
}
