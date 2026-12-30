// 리눅스의 빠른 읽기(commands/monitoring/linux/fast.ts)를 읽는다. 모르는 모양의 줄은 버린다
import { devicesMax } from '../config/monitoring'
import { body, count, decimal, deviceName, type Sample } from './sample'

const words = (text: string): string[] => text.trim().split(/\s+/)

export function parseLinux(stdout: string): Sample | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const files = new Map<string, string[]>()
  const nics = new Set<string>()
  const disks = new Set<string>()
  for (const line of text.split('\n')) {
    if (line.startsWith('nic=')) nics.add(deviceName(line.slice(4)))
    else if (line.startsWith('disk=')) disks.add(deviceName(line.slice(5)))
    else if (line.startsWith('/proc/')) {
      const at = line.indexOf(':')
      const file = line.slice(0, at)
      const lines = files.get(file)
      if (lines) lines.push(line.slice(at + 1))
      else files.set(file, [line.slice(at + 1)])
    }
  }
  const lines = (file: string): string[] => files.get(`/proc/${file}`) ?? []
  const sample: Sample = {}

  const uptime = decimal(words(lines('uptime')[0] ?? '')[0])
  if (uptime !== undefined) sample.time = sample.uptime = uptime
  const boot = lines('sys/kernel/random/boot_id')[0]?.trim()
  if (boot && /^[0-9a-f-]{8,40}$/i.test(boot)) sample.bootId = boot

  const load = words(lines('loadavg')[0] ?? '').slice(0, 3).map(decimal)
  if (load.length === 3 && load.every((n) => n !== undefined)) sample.load = load as [number, number, number]

  let cores = 0
  for (const line of lines('stat')) {
    if (/^cpu\d+ /.test(line)) cores++
    if (!line.startsWith('cpu ')) continue
    // user nice system idle iowait irq softirq steal guest guest_nice. guest는 user에 이미 들어 있다
    const ticks = words(line).slice(1, 9).map(count)
    if (ticks.length < 4 || ticks.some((n) => n === undefined)) continue
    const at = (i: number): number => ticks[i] ?? 0
    sample.cpuTicks = { total: (ticks as number[]).reduce((a, b) => a + b, 0), idle: at(3), iowait: at(4), steal: at(7) }
  }
  if (cores > 0) sample.cores = cores

  const memory = new Map<string, number>()
  for (const line of lines('meminfo')) {
    const found = /^([A-Za-z]+):\s+(\d+) kB$/.exec(line)
    const value = count(found?.[2])
    if (found && value !== undefined) memory.set(found[1]!, value * 1024)
  }
  const total = memory.get('MemTotal')
  const parts = ['MemFree', 'Buffers', 'Cached'].map((key) => memory.get(key))
  const available = memory.get('MemAvailable') ?? (parts.every((n) => n !== undefined) ? parts.reduce((a, b) => a! + b!, 0) : undefined)
  if (total && available !== undefined) sample.memory = { total, used: Math.max(0, total - available) }
  const swapTotal = memory.get('SwapTotal')
  const swapFree = memory.get('SwapFree')
  if (swapTotal !== undefined && swapFree !== undefined) sample.swap = { total: swapTotal, used: Math.max(0, swapTotal - swapFree) }

  const net = new Map<string, [number, number]>()
  for (const line of lines('net/dev')) {
    const at = line.lastIndexOf(':')
    if (at < 0) continue
    const name = deviceName(line.slice(0, at))
    const values = words(line.slice(at + 1))
    const rx = count(values[0])
    const tx = count(values[8])
    if (name && name !== 'lo' && rx !== undefined && tx !== undefined && net.size < devicesMax) net.set(name, [rx, tx])
  }
  // 물리 장치가 있으면 그것만. docker, veth, 터널은 물리 장치를 또 지나서 두 번 세진다
  const real = new Map([...net].filter(([name]) => nics.has(name)))
  if (net.size > 0) sample.net = real.size > 0 ? real : net

  const io = new Map<string, [number, number]>()
  for (const line of lines('diskstats')) {
    const values = words(line)
    const name = deviceName(values[2] ?? '')
    const read = count(values[5])
    const written = count(values[9])
    // 섹터는 장치와 상관없이 512 byte로 센다
    if (disks.has(name) && read !== undefined && written !== undefined && io.size < devicesMax) io.set(name, [read * 512, written * 512])
  }
  if (io.size > 0) sample.disk = io

  const tcp = lines('net/snmp').filter((line) => line.startsWith('Tcp:')).map(words)
  if (tcp.length === 2) {
    const value = (key: string): number | undefined => count(tcp[1]![tcp[0]!.indexOf(key)])
    const out = value('OutSegs')
    const retrans = value('RetransSegs')
    if (out !== undefined && retrans !== undefined) sample.tcp = { out, retrans }
  }
  return sample
}
