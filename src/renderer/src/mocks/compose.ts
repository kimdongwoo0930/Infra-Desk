import { mockRemade } from './containers'
// compose 재배포의 예시. app은 nginx의 설정이 바뀌어 다시 만들고, 나머지 스택은 바뀐 것이 없다
import type { ComposeRun, ComposeService, ComposeStatus } from '../../../shared/models/containers'
import { upFlags, withOptions } from '../../../shared/rules/upOptions'
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { broughtUp } from './revive'

type Api = Pick<InfraDeskApi['containers'], 'composeCheck' | 'composeStart' | 'composeResume' | 'composeRun' | 'composeDismiss' | 'onCompose'>

// app은 Dockerfile로 만드는 서비스가 있고, monitoring은 도는 중에 끊긴다
const BUILDS: Record<string, string[]> = { app: ['worker'] }
const resumes = new Map<string, () => void>()

const runs = new Map<string, ComposeRun>()
const listeners = new Set<(serverId: string, run: ComposeRun) => void>()

export const mockRedeploys = (serverId: string): Record<string, ComposeStatus> | undefined => {
  const mine = [...runs].filter(([key]) => key.startsWith(`${serverId}\n`))
  return mine.length ? Object.fromEntries(mine.map(([, run]) => [run.project, run.status])) : undefined
}

const command = (project: string, fresh?: boolean): string =>
  fresh ? `docker compose -p ${project} --project-directory /home/ubuntu/${project} -f /home/ubuntu/${project}/compose.yml up -d` : `docker compose -p ${project} -f /home/ubuntu/${project}/${project === 'app' ? 'docker-compose.yml' : 'compose.yaml'} up -d`

const servicesOf = (project: string, fresh?: boolean): ComposeService[] =>
  fresh
    ? [`${project}-web`, `${project}-db`].map((name) => ({ name, action: 'create' }))
    : project === 'app'
    ? [{ name: 'nginx', action: 'config' }, ...['api', 'postgres', 'redis', 'worker'].map((name) => ({ name, action: 'same' as const }))]
    : ['exporter', 'grafana', 'prometheus'].map((name) => ({ name, action: 'same' as const }))

export function composeMock(refresh: () => void, wait: () => Promise<unknown>): Api {
  const tell = (serverId: string, run: ComposeRun): void => listeners.forEach((cb) => cb(serverId, { ...run, lines: [...run.lines] }))
  return {
    async composeCheck(_serverId, project) {
      await wait()
      return { state: 'ok', plan: { project, ticket: 'mock', command: command(project), services: servicesOf(project), canPull: true, ...(BUILDS[project] && { builds: BUILDS[project] }) } }
    },
    async composeStart(serverId, project, ticket, options) {
      const fresh = ticket === 'fresh'
      const key = `${serverId}\n${project}`
      if (runs.get(key)?.status === 'running') return { state: 'busy' }
      const run: ComposeRun = { project, ...(fresh && { fresh }), status: 'running', startedAt: Date.now(), command: command(project, fresh) + upFlags(options), services: withOptions(servicesOf(project, fresh), BUILDS[project] ?? [], options), lines: [], dropped: 0 }
      runs.set(key, run)
      const lines = fresh ? servicesOf(project, fresh).flatMap(({ name }) => [`Container ${name}-1  Created`, `Container ${name}-1  Started`]) : project === 'app' ? ['Container app-redis-1  Running', 'Container app-postgres-1  Running', 'Container app-nginx-1  Recreate', 'Container app-nginx-1  Recreated', 'Container app-nginx-1  Starting', 'Container app-nginx-1  Started'] : [`Container ${project}-grafana-1  Running`]
      if (project === 'monitoring') {
        window.setTimeout(() => {
          run.lines.push(lines[0]!)
          run.lost = 'password'
          tell(serverId, run)
        }, 700)
        resumes.set(key, () => {
          delete run.lost
          Object.assign(run, { status: 'done', ms: Date.now() - run.startedAt })
          tell(serverId, run)
          refresh()
        })
        refresh()
        tell(serverId, run)
        return { state: 'started' }
      }
      lines.forEach((line, i) =>
        window.setTimeout(() => {
          run.lines.push(line)
          if (i === lines.length - 1) {
            Object.assign(run, { status: 'done', ms: Date.now() - run.startedAt })
            if (fresh) broughtUp(serverId, project)
            else if (serverId === 'ct-board') mockRemade(serverId, project)
          }
          tell(serverId, run)
          refresh()
        }, 700 * (i + 1))
      )
      refresh()
      tell(serverId, run)
      return { state: 'started' }
    },
    async composeResume(serverId, project) {
      await wait()
      resumes.get(`${serverId}\n${project}`)?.()
      return { state: 'started' }
    },
    composeRun: async (serverId, project) => runs.get(`${serverId}\n${project}`),
    async composeDismiss(serverId, project) {
      runs.delete(`${serverId}\n${project}`)
      refresh()
    },
    onCompose(cb) {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}
