// 앱에서 삭제한 컨테이너의 기록. 지금은 화면에 보이지 않고, 나중에 다시 켜는 기능이 쓴다.
// 환경변수와 명령·인자는 담지 않는다: 비밀값일 수 있다
import type { Container, ContainerMount, ContainerPort } from '../../shared/models/containers'
import { isRecord, JsonDoc, type Report } from './jsonDoc'
import { Queue } from './queue'

export interface RemovedContainer {
  name: string
  image: string
  /** unusable: 다시 켤 수 없는 것(compose run, v1, 거르거나 자른 경로) */
  compose?: { project: string; service: string; files: string[]; workingDir?: string; envFiles?: string[]; unusable?: true }
  ports: ContainerPort[]
  mounts: ContainerMount[]
  networks: string[]
  restartPolicy: string
  /** ms */
  removedAt: number
}

/** 서버 → 새것이 뒤에 */
type Removed = Record<string, RemovedContainer[]>

const entry = (raw: unknown): raw is RemovedContainer =>
  isRecord(raw) && typeof raw['name'] === 'string' && typeof raw['image'] === 'string' && Array.isArray(raw['ports']) && Array.isArray(raw['mounts']) && Array.isArray(raw['networks']) && typeof raw['removedAt'] === 'number'

export function createRemovedContainers({ path, max, report, now = Date.now }: { path: string; max: number; report: Report; now?: () => number }) {
  const doc = new JsonDoc<Removed>({
    path,
    version: 1,
    parse: (raw) => (isRecord(raw['servers']) ? Object.fromEntries(Object.entries(raw['servers']).flatMap(([id, list]) => (Array.isArray(list) ? [[id, list.filter(entry)]] : []))) : null),
    serialize: (servers) => ({ servers }),
    fallback: () => ({})
  })
  doc.load(report)
  // 읽고 고쳐 쓰는 일이 겹치지 않게
  const queue = new Queue()

  return {
    list: (serverId: string): readonly RemovedContainer[] => doc.data[serverId] ?? [],

    /** 목록이 이미 받은 칸에서 아래의 것만 옮긴다 */
    add(serverId: string, { name, image, compose, ports, mounts, networks, restartPolicy }: Container): Promise<void> {
      const mine: RemovedContainer = {
        name,
        image,
        ...(compose && {
          compose: {
            project: compose.project,
            service: compose.service,
            files: compose.configFiles,
            ...(compose.workingDir !== undefined && { workingDir: compose.workingDir }),
            ...(compose.envFiles && { envFiles: compose.envFiles }),
            ...((compose.oneoff || compose.inexact || compose.envInexact || compose.version?.startsWith('1.')) && { unusable: true as const })
          }
        }),
        ports,
        mounts,
        networks,
        restartPolicy,
        removedAt: now()
      }
      return queue.run(() => doc.save({ ...doc.data, [serverId]: [...(doc.data[serverId] ?? []), mine].slice(-max) }))
    },

    /** [목록에서 삭제]. match에 맞는 기록을 지운다 */
    remove(serverId: string, match: (one: RemovedContainer) => boolean): Promise<void> {
      return queue.run(async () => {
        const mine = doc.data[serverId] ?? []
        const rest = mine.filter((one) => !match(one))
        if (rest.length !== mine.length) await doc.save({ ...doc.data, [serverId]: rest })
      })
    },

    /** 서버를 목록에서 지웠다 */
    forget(serverId: string): Promise<void> {
      return queue.run(async () => {
        if (!Object.hasOwn(doc.data, serverId)) return
        const { [serverId]: _, ...rest } = doc.data
        await doc.save(rest)
      })
    }
  }
}

export type RemovedContainers = ReturnType<typeof createRemovedContainers>
