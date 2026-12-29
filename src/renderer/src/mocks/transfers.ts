// 예시의 전송: 실제로 옮기지 않고 진행만 흉내 낸다. 'README.md'는 같은 이름이 있는 것으로 한다
import type { NameAnswer, SameName, Transfer, TransferBridge } from '../../../shared/models/transfer'
import { delay, ok } from './store'
import { DAY } from './timing'

const TICK_MS = 250
const rows = new Map<number, Transfer>()
const watchers = new Set<(all: Transfer[]) => void>()
const looks = new Map<string, { ticket: number; paths: string[]; folder?: string }>()
let last = 0
let ticket = 0
let timer: ReturnType<typeof setInterval> | undefined

const list = (): Transfer[] => [...rows.values()].map((row) => ({ ...row }))
const tell = (): void => watchers.forEach((cb) => cb(list()))
const running = (row: Transfer): boolean => row.state === 'running' || row.state === 'waiting'
const unfinished = (row: Transfer): boolean => running(row) || row.state === 'paused' || row.state === 'asking'

/** 멈추고 묻는 줄의 모양을 처음부터 볼 수 있게 */
function seed(serverId: string, name: string, more: Partial<Transfer>): void {
  const id = ++last
  rows.set(id, { id, serverId, direction: 'upload', folder: '/home/ubuntu/backups', name, isFolder: false, files: 1, filesDone: 0, bytes: 100_000_000, bytesDone: 41_000_000, state: 'paused', ...more })
}
seed('discord-bot', 'dump.sql', { auto: true })
seed('discord-bot', 'images.tar', { message: '서버에 공간이 부족해요' })
seed('discord-bot', 'bot.log.2.gz', { direction: 'download', bytesDone: 63_000_000 })
seed('discord-bot', 'config.py', { state: 'asking', ask: { kind: 'source', count: 1 } })
seed('discord-bot', 'assets', { isFolder: true, files: 12, filesDone: 5, state: 'asking', ask: { kind: 'target', count: 3, places: ['logo.png', 'banner.png', 'icons/app.svg'] } })
seed('discord-bot', 'logs', { direction: 'download', isFolder: true, files: 40, filesDone: 39, bytesDone: 97_000_000, state: 'stopped', message: '파일 1개를 받지 못했어요', left: 1, failures: ['app/error.log'] })

function step(): void {
  for (const row of rows.values()) {
    if (!running(row)) continue
    row.state = 'running'
    row.bytesDone = Math.min(row.bytes, row.bytesDone + 700_000)
    row.filesDone = Math.floor((row.files * row.bytesDone) / row.bytes)
    if (row.bytesDone === row.bytes) row.state = 'done'
  }
  tell()
  if (![...rows.values()].some(running)) {
    clearInterval(timer)
    timer = undefined
  }
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const isFolder = (name: string): boolean => !name.includes('.')

/** folder가 있으면 업로드 */
function looked(serverId: string, paths: string[], folder?: string) {
  const next = { ticket: ++ticket, paths, folder }
  looks.set(serverId, next)
  const same: SameName[] = paths
    .filter((path) => baseName(path) === 'README.md')
    .map((_, key) => ({ key, path: 'README.md', name: 'README.md', incoming: 'file', existing: 'file', canMerge: false, canOverwrite: true, suggested: 'README (1).md', there: { size: 1200, modifiedAt: Date.now() - 3 * DAY }, coming: { size: 1800, modifiedAt: Date.now() - DAY } }))
  return ok({ ticket: next.ticket, files: paths.length, bytes: 6_400_000, same, skipped: { links: 0, special: 0, badName: 0, denied: 0 } })
}

export const transfers: TransferBridge = {
  async look(serverId, paths) {
    await delay()
    return looked(serverId, paths)
  },
  async lookUpload(serverId, folder, files) {
    await delay()
    return looked(serverId, files.map((file) => file.name), folder)
  },
  async pickUpload(serverId, folder) {
    await delay()
    return looked(serverId, ['logo.png', 'README.md'], folder)
  },
  onPicked: () => () => {},
  async lookCancel(serverId) {
    looks.delete(serverId)
  },
  async start(serverId, asked, answers: NameAnswer[]) {
    const look = looks.get(serverId)
    if (!look || look.ticket !== asked) return { ok: false, code: 'stale', message: '다시 골라 주세요' }
    looks.delete(serverId)
    const skip = answers.some((one) => one.do === 'skip')
    const ids = look.paths
      .map(baseName)
      .filter((name) => !(skip && name === 'README.md'))
      .map((name) => {
        const id = ++last
        const folder = isFolder(name)
        rows.set(id, { id, serverId, direction: look.folder === undefined ? 'download' : 'upload', ...(look.folder !== undefined && { folder: look.folder }), name, isFolder: folder, files: folder ? 340 : 1, filesDone: 0, bytes: 6_400_000, bytesDone: 0, state: 'waiting', ...(folder && { skipped: { links: 3, special: 0, badName: 0, denied: 0 } }) })
        return id
      })
    timer ??= setInterval(step, TICK_MS)
    tell()
    return ok(ids)
  },
  async checkName(_serverId, _ticket, _key, name) {
    if (!name.trim()) return '이름을 적어 주세요'
    return name === 'README.md' ? '이미 있는 이름이에요' : null
  },
  list: async () => list(),
  takeRestored: async () => [],
  async cancel(id) {
    const row = rows.get(id)
    if (row) row.state = 'cancelled'
    tell()
  },
  async lookAsAdmin() {
    return { ok: false, code: 'stale', message: '다시 골라 주세요' }
  },
  async resume(id) {
    const row = rows.get(id)
    if (!row) return ok(true)
    row.state = 'waiting'
    delete row.auto
    delete row.ask
    delete row.left
    delete row.message
    delete row.failures
    timer ??= setInterval(step, TICK_MS)
    tell()
    return ok(true)
  },
  async resumeAll(serverId) {
    for (const row of [...rows.values()]) if (row.serverId === serverId && row.state === 'paused') await this.resume(row.id)
  },
  async cancelAll(serverId) {
    for (const row of rows.values()) if (row.serverId === serverId && unfinished(row)) row.state = 'cancelled'
    tell()
  },
  async remove(id) {
    rows.delete(id)
    tell()
  },
  async clearDone(serverId) {
    for (const [id, row] of rows) if (row.serverId === serverId && !unfinished(row)) rows.delete(id)
    tell()
  },
  reveal: async () => ok(undefined),
  pickFolder: async () => null,
  onChanged(cb) {
    watchers.add(cb)
    return () => watchers.delete(cb)
  }
}
