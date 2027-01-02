// 앱에서 삭제한 컨테이너의 기록. 지금은 화면에 보이지 않고, 나중에 다시 켜는 기능이 쓴다.
// 환경변수와 명령·인자는 담지 않는다: 비밀값일 수 있다
import type { Container, ContainerMount, ContainerPort } from '../../shared/models/containers'
import { isRecord, JsonDoc, type Report } from './jsonDoc'
import { Queue } from './queue'
import type { Revival } from '../containers/tool'

export interface RemovedContainer {
  name: string
  image: string
  /** unusable: 다시 켤 수 없는 것(compose run, v1, 거르거나 자른 경로) */
  compose?: { project: string; service: string; files: string[]; workingDir?: string; envFiles?: string[]; unusable?: true; /** 이미지의 라벨에서 온 것이 아님을 확인했다 */ checked?: true }
  ports: ContainerPort[]
  mounts: ContainerMount[]
  networks: string[]
  restartPolicy: string
  /** 지운 때의 서버(주소, 계정, 호스트 키). 0.0.6의 기록에는 없다 */
  server?: string
  /** ms */
  removedAt: number
  /**
   * 아래는 compose가 아닌 것을 지우기 전에 읽은 것. 앞의 판의 기록과 못 읽은 것에는 없다(모른다).
   * env는 이름만: 값은 어디에도 적지 않는다
   */
  env?: string[]
  /** 앱이 채우지 않는 설정의 낱말 */
  missing?: string[]
  /** 띄울 때 명령을 주었다 */
  command?: true
  /** 지울 때의 -p. 멈춘 컨테이너는 ports가 비어 있다 */
  bindings?: Revival['ports']
  /** 설정의 일부를 읽지 못했다(목록에서 잘랐거나 확인하지 못함) */
  partial?: true
}

/** 지우기 전에 읽은 것과 지운 곳 */
export interface RemovedRead {
  revival?: Revival
  /** compose로 만든 것의 이미지 라벨에 compose 경로가 있다. 확인하지 못했으면 없다 */
  imageLabeled?: boolean
  server?: string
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
    add(serverId: string, { name, image, compose, ports, mounts, networks, restartPolicy, manyPorts, manyMounts, cut }: Container, { revival, imageLabeled, server }: RemovedRead = {}): Promise<void> {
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
            ...((compose.oneoff || compose.inexact || compose.envInexact || compose.version?.startsWith('1.') || imageLabeled === true) && { unusable: true as const }),
            ...(imageLabeled === false && { checked: true as const })
          }
        }),
        ports,
        mounts,
        networks,
        restartPolicy,
        removedAt: now(),
        ...(server !== undefined && { server }),
        ...(revival && { env: revival.env, missing: revival.missing, bindings: revival.ports, ...(revival.command && { command: true as const }) }),
        ...((manyPorts || manyMounts || cut || revival?.unsure || mounts.some((one) => one.inexact)) && { partial: true as const })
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
