// [다시 켜기]의 예시: 컨테이너 없음, 일부 실행, 모두 실행, 파일 없음, 같은 이름의 다른 스택, 남의 파일, 아주 긴 경로, 지운 컨테이너.
// '컨테이너-0개'는 찾은 것이 없고, '컨테이너-1개'는 다 찾지 못했다.
// 칸: uptime-kuma(같은 이름, 없는 볼륨, 채우지 못하는 것), legacy-api(0.0.6의 기록), gone-image(이미지 없음).
// 호스트 포트 80은 겹쳐 실패하고, 이름에 crash가 있으면 바로 꺼진다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { ComposeCheck, ImageList, PullRun, ReviveFile, ReviveList, ReviveRemoved, ReviveRun, RunDraft } from '../../../shared/models/containers'
import { containerId, mockCreated } from './containers'

type Api = Pick<InfraDeskApi['containers'], 'composeCheckFile' | 'composeCheckPath' | 'reviveList' | 'reviveFind' | 'reviveForget' | 'reviveImages' | 'reviveForm' | 'reviveRun' | 'onLocked' | 'pullStart' | 'pullList' | 'pullResume' | 'onPull'>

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

const run = (at: number, name: string, image: string, days: number): ReviveRun => ({ at, name, image, removedAt: Date.now() - days * DAY })

const RUNS: ReviveRun[] = [run(21, 'uptime-kuma', 'louislam/uptime-kuma:1', 1), run(22, 'legacy-api', 'registry.example.com/team/legacy-api:2024.11', 12), run(23, 'gone-image', 'ghcr.io/example/gone:latest', 40)]

const IMAGES: ImageList = {
  state: 'ok',
  images: [
    { at: 31, name: 'louislam/uptime-kuma:1', size: 430 * 1024 ** 2, createdAt: Date.now() - 22 * DAY, usedBy: [] },
    { at: 32, name: 'postgres:16', size: 432 * 1024 ** 2, createdAt: Date.now() - 70 * DAY, usedBy: ['blog-db-1', 'shop-db-1'] },
    { at: 33, name: 'nginx:1.27-alpine', size: 48 * 1024 ** 2, createdAt: Date.now() - 400 * DAY, usedBy: ['blog-web-1'] },
    { at: 34, name: 'shop-web:latest', size: 1.4 * 1024 ** 3, createdAt: Date.now() - 3 * DAY, usedBy: ['shop-web-1'] },
    { at: 35, name: 'shop-web:2026-12-30', size: 1.4 * 1024 ** 3, createdAt: Date.now() - 3 * DAY, usedBy: ['shop-web-1'] },
    { at: 36, name: `registry.example.com/clients/2026/${LONG}:release-candidate`, size: 90 * 1024 ** 2, createdAt: Date.now(), usedBy: [] }
  ],
  unnamed: 3
}

const draft = (at: number, name: string, image: string, more: Partial<RunDraft> = {}): RunDraft => ({ at, name, image, ports: [], mounts: [], env: [], networks: [], restart: 'unless-stopped', command: '', missing: [], networkOptions: ['blog_default', 'shop_default'], check: { nameTaken: false, imageMissing: false, volumes: {}, folders: {} }, ...more })

const DRAFTS: Record<number, RunDraft> = {
  21: draft(21, 'uptime-kuma', 'louislam/uptime-kuma:1', {
    ports: [{ host: '3001', container: '3001', proto: 'tcp', ip: '' }],
    mounts: [{ source: 'uptime-kuma-data', target: '/app/data', readonly: false }, { source: 'kuma-logs', target: '/app/logs', readonly: false }, { source: '/srv/kuma/certs', target: '/certs', readonly: true }],
    env: ['TZ', 'ADMIN_TOKEN'],
    missing: ['privileged', 'memory'],
    hadCommand: true,
    check: { nameTaken: true, imageMissing: false, volumes: { 'uptime-kuma-data': true, 'kuma-logs': false }, folders: { '/srv/kuma/certs': false } }
  }),
  22: draft(22, 'legacy-api', 'registry.example.com/team/legacy-api:2024.11', { ports: [{ host: '80', container: '8080', proto: 'tcp', ip: '192.168.0.20' }], networks: ['blog_default', 'shop_default'], restart: 'always', envUnknown: true, portsUnknown: true, partial: true }),
  23: draft(23, 'gone-image', 'ghcr.io/example/gone:latest', { check: { nameTaken: false, imageMissing: true, volumes: {}, folders: {} } })
}

const lists = new Map<string, ReviveList>()
const searched = new Set<string>()

function listOf(serverId: string): ReviveList {
  let list = lists.get(serverId)
  if (!list) {
    list = serverId === 'ct-revive' ? { files: [...FILES, file(8, 'reports', '/home/ubuntu/reports/compose.yml', 0, 0, { known: true })], removed: [...REMOVED], runs: [...RUNS] } : { files: serverId === 'ct-one' ? [FILES[0]!] : [], removed: [] }
    lists.set(serverId, list)
  }
  if (!searched.has(serverId)) return { ...list, files: list.files.filter((one) => one.known) }
  return { ...list, searched: serverId === 'ct-one' ? 'more' : 'done' }
}

export function broughtUp(serverId: string, project: string): void {
  const list = lists.get(serverId)
  if (list) lists.set(serverId, { ...list, files: list.files.map((one) => (one.name === project ? { ...one, project, total: 2, running: 2 } : one)), removed: list.removed.filter((one) => one.project !== project) })
}

const plan = (project: string, path: string): ComposeCheck => ({
  state: 'ok',
  plan: { project, ticket: 'fresh', fresh: true, command: `docker compose -p ${project} --project-directory ${path.slice(0, path.lastIndexOf('/'))} -f ${path} up -d`, services: [`${project}-web`, `${project}-db`].map((name) => ({ name, action: 'create' })) }
})

// 받기: gone-image는 되고, 이미지마다 실패가 다르다. 긴 이름은 끊겼다가 [결과 보기]로 이어진다
const PULL_FAILS: Record<string, string> = {
  'nginx:1.27-alpine': '받을 수 없는 이미지예요. 로그인이 필요하거나 저장소에 없는 이름이에요',
  'postgres:16': '맥의 키체인을 ssh에서 열 수 없어요. 서버에서 직접 로그인 정보를 풀어 주세요',
  'shop-web:latest': '서버의 저장 공간이 모자라요',
  'shop-web:2026-12-30': '서버에서 저장소에 닿지 못했어요. 네트워크를 확인해 주세요'
}
const pulls = new Map<string, PullRun>()
const pullListeners = new Set<(serverId: string, run: PullRun) => void>()
const tellPull = (serverId: string, run: PullRun): void => {
  pulls.set(`${serverId}\n${run.image}`, { ...run })
  pullListeners.forEach((cb) => cb(serverId, { ...run }))
}

export function reviveMock(wait: () => Promise<unknown>, send: () => void): Api {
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
      lists.set(serverId, service === undefined ? { files: list.files.filter((one) => one.at !== at), removed: list.removed.filter((one) => one.at !== at), ...(list.runs && { runs: list.runs.filter((one) => one.at !== at) }) } : { ...list, removed: list.removed.filter((one) => !(one.at === at && one.service === service)) })
    },
    async reviveImages(serverId) {
      await wait()
      if (serverId === 'ct-zero') return { state: 'ok', images: [], unnamed: 0 }
      if (serverId === 'ct-one') return { state: 'failed', images: [], unnamed: 0 }
      return IMAGES
    },
    async reviveForm(_serverId, at) {
      await wait()
      if (DRAFTS[at]) return { state: 'ok', draft: DRAFTS[at] }
      const image = IMAGES.images.find((one) => one.at === at)
      if (!image) return { state: 'failed' }
      const name = image.name.split('/').at(-1)!.split(':')[0]!
      return { state: 'ok', draft: draft(at, name, image.name, { restart: 'no', ports: [{ host: '3001', container: '3001', proto: 'tcp', ip: '127.0.0.1' }], mounts: [{ source: '', target: '/app/data', readonly: false }] }) }
    },
    async reviveRun(serverId, _at, spec) {
      await wait()
      const taken = spec.ports.findIndex((one) => one.host === '80')
      if (taken >= 0) return { state: 'failed', errors: { [`port.${taken}`]: '서버의 80번 포트를 이미 쓰고 있어요' } }
      const crashed = spec.name.includes('crash')
      const list = lists.get(serverId)
      if (list?.runs) lists.set(serverId, { ...list, runs: list.runs.filter((one) => one.name !== spec.name) })
      const id = containerId(900 + Math.floor(Math.random() * 90))
      mockCreated(serverId, { id, name: spec.name, crashed })
      // 진짜처럼 답보다 목록이 먼저 간다
      send()
      await wait()
      return { state: crashed ? 'exited' : 'done', id }
    },
    onLocked: () => () => {},
    async pullStart(serverId, at) {
      const image = DRAFTS[at]?.image ?? IMAGES.images.find((one) => one.at === at)?.name
      if (!image) return { state: 'failed' }
      tellPull(serverId, { image, status: 'running' })
      window.setTimeout(() => tellPull(serverId, { image, status: 'running', line: 'a2318d6c47ec: Downloading  18.5MB/41.2MB' }), 600)
      if (image.startsWith('registry.example.com/clients')) window.setTimeout(() => tellPull(serverId, { image, status: 'running', lost: 'password' }), 1500)
      else
        window.setTimeout(() => {
          const message = PULL_FAILS[image]
          if (message) return tellPull(serverId, { image, status: 'failed', message })
          const draft = Object.values(DRAFTS).find((one) => one.image === image)
          if (draft) draft.check = { ...draft.check, imageMissing: false }
          tellPull(serverId, { image, status: 'done' })
        }, 2500)
      return { state: 'started' }
    },
    pullList: async (serverId) => [...pulls].filter(([key]) => key.startsWith(`${serverId}\n`)).map(([, run]) => ({ ...run })),
    async pullResume(serverId, image) {
      await wait()
      tellPull(serverId, { image, status: 'done' })
      return { state: 'started' }
    },
    onPull(cb) {
      pullListeners.add(cb)
      return () => void pullListeners.delete(cb)
    }
  }
}
