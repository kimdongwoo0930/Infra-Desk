// 느린 읽기(commands/monitoring의 slow)를 읽는다: 디스크의 크기와 inode
import type { DiskUsage } from '../../shared/models/overview'
import { shown } from '../../shared/rules/text'
import { disksMax, mountNameMaxChars } from '../config/monitoring'
import { body, count, sections } from './sample'

/** 속일 수 없게 안 보이는 글자를 빼고 자른다. 줄바꿈도 빠진다 */
const mountName = (text: string): string => shown(text, mountNameMaxChars)

function usage(mount: string, total: number, free: number, available: number, inodes?: number, inodesFree?: number): DiskUsage | undefined {
  if (!Number.isSafeInteger(total) || total <= 0 || free > total) return undefined
  return {
    mount: mountName(mount),
    total,
    used: total - free,
    available: Math.min(available, total),
    // btrfs, vfat은 inode의 수를 0으로 답한다
    ...(inodes && inodesFree !== undefined && inodesFree <= inodes && { inodes: { total: inodes, used: inodes - inodesFree } })
  }
}

export function parseLinuxDisks(stdout: string): DiskUsage[] | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const found: DiskUsage[] = []
  for (const line of text.split('\n')) {
    // fs 종류 마운트 블록크기 조각크기 전체 빈것 쓸수있는것 inode 빈inode
    const [tag, , escaped, ...rest] = line.split(' ')
    if (tag !== 'fs' || !escaped?.startsWith('/') || rest.length !== 7) continue
    const [block, fragment, blocks, free, available, inodes, inodesFree] = rest.map(count)
    // 블록 수의 단위는 조각 크기다. 모르는 stat이면 블록 크기
    const size = fragment || block
    if (!size || blocks === undefined || free === undefined || available === undefined) continue
    const mount = escaped.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
    const disk = usage(mount, blocks * size, free * size, available * size, inodes, inodesFree)
    if (disk && found.length < disksMax) found.push(disk)
  }
  return found
}

const MOUNTED = /^(\/dev\/disk\S+) on [\s\S]*? \(([^()\n]*)\)$/gm
/** 마운트 이름은 다음 항목이 시작하기 전까지다(이름에 줄바꿈이 있을 수 있다) */
const DF = /^(\/dev\/disk\S+) +(\d+) +(\d+) +(\d+) +\d+% +(\d+) +(\d+) +(?:\d+%|-) +(\/[\s\S]*?)(?=\n\/dev\/|\n\S[^\n]*? +\d+ +\d+ +\d+ +\d+% |(?![\s\S]))/gm
const DATA = '/System/Volumes/Data'

export function parseMacDisks(stdout: string): DiskUsage[] | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const found = sections(text)
  const readOnly = new Set<string>()
  const types = new Map<string, string>()
  for (const [, device, flags] of (found.get('mount') ?? '').matchAll(MOUNTED)) {
    const list = flags!.split(', ')
    types.set(device!, list[0]!)
    if (list.includes('read-only')) readOnly.add(device!)
  }
  const rows = [...(found.get('df') ?? '').matchAll(DF)].map(([, device, blocks, used, available, iused, ifree, mount]) => ({
    device: device!,
    mount: mount!,
    total: count(blocks),
    used: count(used),
    available: count(available),
    iused: count(iused),
    ifree: count(ifree)
  }))
  const data = rows.find((row) => row.mount === DATA)
  // APFS의 볼륨은 한 그릇(disk3s…)의 빈 곳을 같이 쓴다. 그릇마다 하나만
  const container = (device: string): string => (types.get(device) === 'apfs' ? device.replace(/s\d+(s\d+)?$/, '') : device)
  const seen = new Set<string>()
  const disks: DiskUsage[] = []
  const add = (row: (typeof rows)[number], mount: string): void => {
    if (row.total === undefined || row.available === undefined || disks.length >= disksMax) return
    const inodes = row.iused !== undefined && row.ifree !== undefined ? row.iused + row.ifree : undefined
    // "/"와 APFS: 쓴 양 = 전체 − 남은 양. 볼륨 하나의 값은 그릇의 것이 아니다
    const free = types.get(row.device) === 'apfs' || row.used === undefined ? row.available : row.total - row.used
    const disk = usage(mount, row.total * 1024, free * 1024, row.available * 1024, inodes, row.ifree)
    if (!disk) return
    seen.add(container(row.device))
    disks.push(disk)
  }
  // "/"는 읽기 전용인 시스템 볼륨이라 Data의 값으로
  if (data) add(data, '/')
  for (const row of rows) {
    if (row === data || row.mount.startsWith('/System/Volumes/') || (data && row.mount === '/')) continue
    if (readOnly.has(row.device) || seen.has(container(row.device))) continue
    add(row, row.mount)
  }
  return disks
}
