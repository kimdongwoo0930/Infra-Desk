// [다시 켜기]의 예시: 컨테이너 없음, 일부 실행, 모두 실행, 파일 없음, 같은 이름의 다른 스택, 남의 파일, 아주 긴 경로, 지운 컨테이너.
// '컨테이너-0개'는 찾은 것이 없고, '컨테이너-1개'는 다 찾지 못했다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { ComposeCheck, ReviveFile, ReviveList, ReviveRemoved } from '../../../shared/models/containers'

type Api = Pick<InfraDeskApi['containers'], 'composeCheckFile' | 'composeCheckPath' | 'reviveList' | 'reviveFind' | 'reviveForget'>

const DAY = 24 * 60 * 60 * 1000
const LONG = 'a-very-long-folder-name-for-the-weekly-report-service'

const file = (at: number, name: string, path: string, running: number, total: number, more: Partial<ReviveFile> = {}): ReviveFile => ({ at, name, files: [path], project: name, running, total, ...more })

const FILES: ReviveFile[] = [
  file(1, 'notes', '/home/ubuntu/notes/compose.yml', 0, 0, { known: true }),
  file(2, 'blog', '/home/ubuntu/blog/compose.yaml', 1, 2, { known: true }),
  file(3, 'shop', '/home/ubuntu/shop/docker-compose.yml', 2, 2, { known: true }),
  file(4, 'old-site', '/home/ubuntu/old-site/compose.yml', 0, 0, { known: true, missing: true }),
  file(5, 'wiki', '/srv/wiki/compose.yml', 0, 0, { project: undefined }),
  file(6, 'team', '/srv/team/compose.yml', 0, 0, { project: undefined }),
  file(7, LONG, `/home/ubuntu/projects/clients/2026/${LONG}/deploy/production/docker-compose.dev.yml`, 0, 0, { project: undefined })
]

const removed = (at: number, name: string, project: string, path: string, days: number): ReviveRemoved => ({ at, name, service: name, project, file: path, removedAt: Date.now() - days * DAY })

const REMOVED: ReviveRemoved[] = [removed(1, 'notes-worker', 'notes', '/home/ubuntu/notes/compose.yml', 1), removed(8, 'report-cron', 'reports', '/home/ubuntu/reports/compose.yml', 3)]

const lists = new Map<string, ReviveList>()
const searched = new Set<string>()

function listOf(serverId: string): ReviveList {
  let list = lists.get(serverId)
  if (!list) {
    list = serverId === 'ct-revive' ? { files: [...FILES, file(8, 'reports', '/home/ubuntu/reports/compose.yml', 0, 0, { known: true })], removed: [...REMOVED] } : { files: serverId === 'ct-one' ? [FILES[0]!] : [], removed: [] }
    lists.set(serverId, list)
  }
  if (!searched.has(serverId)) return { ...list, files: list.files.filter((one) => one.known) }
  return { ...list, searched: serverId === 'ct-one' ? 'more' : 'done' }
}

export function broughtUp(serverId: string, project: string): void {
  const list = lists.get(serverId)
  if (list) lists.set(serverId, { files: list.files.map((one) => (one.name === project ? { ...one, project, total: 2, running: 2 } : one)), removed: list.removed.filter((one) => one.project !== project) })
}

const plan = (project: string, path: string): ComposeCheck => ({
  state: 'ok',
  plan: { project, ticket: 'fresh', fresh: true, command: `docker compose -p ${project} --project-directory ${path.slice(0, path.lastIndexOf('/'))} -f ${path} up -d`, services: [`${project}-web`, `${project}-db`].map((name) => ({ name, action: 'create' })) }
})

export function reviveMock(wait: () => Promise<unknown>): Api {
  return {
    async composeCheckFile(serverId, at) {
      await wait()
      const row = listOf(serverId).files.find((one) => one.at === at)
      if (!row) return { state: 'failed' }
      if (row.name === 'wiki') return { state: 'refused', why: 'taken' }
      if (row.name === 'team') return { state: 'refused', why: 'owner', file: row.files[0]! }
      // 컨테이너가 남아 있는 스택은 재배포의 계획
      if (row.total > 0) return { state: 'ok', plan: { project: row.name, ticket: 'mock', command: `docker compose -p ${row.name} -f ${row.files[0]} up -d`, services: [{ name: 'web', action: 'same' }, { name: 'db', action: 'start' }] } }
      return plan(row.name, row.files[0]!)
    },
    async composeCheckPath(_serverId, path) {
      await wait()
      return plan(path.split('/').at(-2) || 'stack', path)
    },
    reviveList: async (serverId) => listOf(serverId),
    async reviveFind(serverId) {
      await wait()
      searched.add(serverId)
      return listOf(serverId)
    },
    async reviveForget(serverId, at, service) {
      const list = lists.get(serverId)
      if (!list) return
      lists.set(serverId, service === undefined ? { files: list.files.filter((one) => one.at !== at), removed: list.removed.filter((one) => one.at !== at) } : { files: list.files, removed: list.removed.filter((one) => !(one.at === at && one.service === service)) })
    }
  }
}
