// macOS의 빠른 읽기(commands/monitoring/mac/fast.ts)를 읽는다
import { devicesMax } from '../config/monitoring'
import { body, count, decimal, deviceName, sections, type Sample } from './sample'

const words = (text: string): string[] => text.trim().split(/\s+/)
const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

export function parseMac(stdout: string): Sample | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const found = sections(text, ['vm', 'sysctl', 'net', 'disk', 'cpu'])
  const part = (name: string): string[] => (found.get(name) ?? '').split('\n')
  const sample: Sample = {}

  const sysctl = new Map<string, string>()
  for (const line of part('sysctl')) {
    const at = line.indexOf(': ')
    if (at > 0) sysctl.set(line.slice(0, at), line.slice(at + 2).trim())
  }
  const cores = count(sysctl.get('hw.ncpu'))
  if (cores) sample.cores = cores
  const boot = sysctl.get('kern.bootsessionuuid')
  if (boot && /^[0-9a-f-]{8,40}$/i.test(boot)) sample.bootId = boot
  const clock = count(words(sysctl.get('kern.monotonicclock_usecs') ?? '')[0])
  if (clock !== undefined) sample.time = clock / 1_000_000
  const load = words(/^\{(.*)\}$/.exec(sysctl.get('vm.loadavg') ?? '')?.[1] ?? '').map(decimal)
  if (load.length === 3 && load.every((n) => n !== undefined)) sample.load = load as [number, number, number]

  const swap = /^total = ([\d.]+)([KMGT]) +used = ([\d.]+)([KMGT])/.exec(sysctl.get('vm.swapusage') ?? '')
  if (swap) {
    const total = decimal(swap[1])
    const used = decimal(swap[3])
    if (total !== undefined && used !== undefined) sample.swap = { total: Math.round(total * UNIT[swap[2]!]!), used: Math.round(used * UNIT[swap[4]!]!) }
  }

  const vm = found.get('vm') ?? ''
  const pageSize = count(/page size of (\d+) bytes/.exec(vm)?.[1])
  const pages = (name: string): number | undefined => count(new RegExp(`^${name}: +(\\d+)\\.$`, 'm').exec(vm)?.[1])
  const total = count(sysctl.get('hw.memsize'))
  const [anonymous, purgeable, wired, compressed] = ['Anonymous pages', 'Pages purgeable', 'Pages wired down', 'Pages occupied by compressor'].map(pages)
  // 활성 상태 보기의 "사용한 메모리": 앱(익명 − 비울 수 있는 것) + wired + 압축
  if (total && pageSize && anonymous !== undefined && purgeable !== undefined && wired !== undefined && compressed !== undefined) {
    const used = (Math.max(0, anonymous - purgeable) + wired + compressed) * pageSize
    sample.memory = { total, used: Math.min(used, total) }
  }

  const net = new Map<string, [number, number]>()
  for (const line of part('net')) {
    const values = words(line)
    // 주소 칸은 없을 수 있어서 뒤에서부터 센다: ... Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
    if (!/^en\d+\*?$/.test(values[0] ?? '') || !values[2]?.startsWith('<Link#') || values.length < 10) continue
    const rx = count(values.at(-5))
    const tx = count(values.at(-2))
    if (rx !== undefined && tx !== undefined && net.size < devicesMax) net.set(deviceName(values[0]!.replace('*', '')), [rx, tx])
  }
  if (net.size > 0) sample.net = net

  // 이름 줄, "KB/t xfrs MB" 줄, 값 줄
  const [names, , values] = part('disk')
  const disks = new Map<string, number>()
  const numbers = words(values ?? '')
  words(names ?? '').slice(0, devicesMax).forEach((name, i) => {
    const megabytes = decimal(numbers[i * 3 + 2])
    if (/^disk\d+$/.test(name) && megabytes !== undefined) disks.set(name, Math.round(megabytes * UNIT['M']!))
  })
  if (disks.size > 0) sample.diskTotal = disks

  // 마지막 줄이 1초 동안의 값이다. 첫 줄은 켜진 뒤의 평균
  const cpu = part('cpu').filter((line) => /^\s*\d/.test(line))
  const idle = cpu.length === 2 ? count(words(cpu[1]!)[2]) : undefined
  if (idle !== undefined && idle <= 100) sample.cpuPercent = 100 - idle
  return sample
}
