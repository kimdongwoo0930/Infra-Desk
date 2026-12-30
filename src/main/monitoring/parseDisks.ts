// 느린 읽기(commands/monitoring의 slow)를 읽는다: 디스크의 크기와 inode
import type { DiskUsage } from '../../shared/models/overview'
import { shown } from '../../shared/rules/text'
import { disksMax, lineMaxChars, mountNameMaxChars } from '../config/monitoring'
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

/** 한 자리에 두 번 붙인 것은 같은 이름으로 두 줄이 온다. 위에 붙은(뒤의) 것 하나만 */
const unique = (disks: DiskUsage[]): DiskUsage[] => [...new Map(disks.map((disk) => [disk.mount, disk])).values()]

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
  return unique(found)
}

// mount와 df는 한 줄씩 읽는다. 마운트 이름에 줄바꿈이 있으면 여러 줄에 걸친다.
// 여러 줄을 한 정규식으로 읽으면 긴 글에서 길이의 제곱만큼 걸린다
const MOUNT_START = /^(\/dev\/disk\S+) on /
const MOUNT_FLAGS = / \(([^()]*)\)$/
const DF_ROW = /^(\/dev\/disk\S+) +(\d+) +(\d+) +(\d+) +\d+% +(\d+) +(\d+) +(?:\d+%|-) +(\/.*)$/
/** 다른 장치의 줄. 이름에 빈칸이 있는 것("map auto_home")도 */
const DF_OTHER = / \d+ +\d+ +\d+ +\d+% /

/** 장치와 그 옵션 */
function mounts(text: string): [device: string, flags: string][] {
  const found: [string, string][] = []
  let device: string | undefined
  for (const line of text.split('\n')) {
    device = MOUNT_START.exec(line)?.[1] ?? device
    const flags = device === undefined ? undefined : MOUNT_FLAGS.exec(line)?.[1]
    if (flags === undefined) continue
    found.push([device!, flags])
    device = undefined
  }
  return found
}

/** df의 항목. 마지막 칸(마운트 이름)은 다음 항목의 줄이 나오기 전까지 */
function dfRows(text: string): string[][] {
  const found: string[][] = []
  let current: string[] | undefined
  for (const line of text.split('\n')) {
    const row = DF_ROW.exec(line)
    if (row) found.push((current = row.slice(1)))
    else if (line.startsWith('/dev/') || (/^\S/.test(line) && DF_OTHER.test(line))) current = undefined
    // 이름은 어차피 자른다. 끝없이 붙이지 않는다
    else if (current && current[6]!.length < lineMaxChars) current[6] += `\n${line}`
  }
  return found
}

const DATA = '/System/Volumes/Data'

export function parseMacDisks(stdout: string): DiskUsage[] | undefined {
  const text = body(stdout)
  if (text === undefined) return undefined
  const found = sections(text, ['mount', 'df'])
  const readOnly = new Set<string>()
  const types = new Map<string, string>()
  for (const [device, flags] of mounts(found.get('mount') ?? '')) {
    const list = flags.split(', ')
    types.set(device, list[0]!)
    if (list.includes('read-only')) readOnly.add(device)
  }
  const rows = dfRows(found.get('df') ?? '').map(([device, blocks, used, available, iused, ifree, mount]) => ({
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
  return unique(disks)
}
