// 앞에 본 compose 스택. `compose down`이나 삭제 뒤에도 다시 띄울 수 있게 서버마다 파일의 경로를 기억한다.
// 경로만 담는다(env 파일의 내용은 아니다). 컨테이너의 라벨에서 온 것이라 믿는 값이 아니다
import { isRecord, JsonDoc, type Report } from './jsonDoc'
import { Queue } from './queue'

export interface KnownStack {
  project: string
  workingDir: string
  files: string[]
  envFiles: string[]
  /** 기억한 때의 서버(주소, 계정, 호스트 키). 지금과 다르면 보이지 않는다 */
  server?: string
}

/** 서버 → 새것이 뒤에 */
type Known = Record<string, KnownStack[]>

const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')
const entry = (raw: unknown): raw is KnownStack => isRecord(raw) && typeof raw['project'] === 'string' && typeof raw['workingDir'] === 'string' && texts(raw['files']) && raw['files'].length > 0 && texts(raw['envFiles'])

const same = (a: KnownStack, b: KnownStack): boolean => JSON.stringify([a.project, a.workingDir, a.files, a.envFiles, a.server]) === JSON.stringify([b.project, b.workingDir, b.files, b.envFiles, b.server])

export function createKnownStacks({ path, max, report }: { path: string; max: number; report: Report }) {
  const doc = new JsonDoc<Known>({
    path,
    version: 2,
    // 앞의 것은 이미지 라벨에서 온 것을 가리지 않고 적었다. 나간 판의 것이 아니라 버린다
    migrations: { 1: () => ({ servers: {} }) },
    parse: (raw) => (isRecord(raw['servers']) ? Object.fromEntries(Object.entries(raw['servers']).flatMap(([id, list]) => (Array.isArray(list) ? [[id, list.filter(entry)]] : []))) : null),
    serialize: (servers) => ({ servers }),
    fallback: () => ({})
  })
  doc.load(report)
  const queue = new Queue()
  const list = (serverId: string): readonly KnownStack[] => doc.data[serverId] ?? []
  const save = (serverId: string, next: KnownStack[]): Promise<void> => doc.save({ ...doc.data, [serverId]: next })

  return {
    list,

    /** 지금 본 것들. 바뀐 것이 있을 때만 적는다(목록을 읽을 때마다 부른다). 파일의 첫 경로가 같으면 같은 것 */
    note(serverId: string, seen: readonly KnownStack[]): Promise<void> {
      return queue.run(async () => {
        const next = [...list(serverId)]
        const now = new Set(seen.map((one) => one.files[0]))
        let changed = false
        for (const stack of seen) {
          const at = next.findIndex((one) => one.files[0] === stack.files[0] && one.server === stack.server)
          if (at >= 0) {
            if (same(next[at]!, stack)) continue
            next.splice(at, 1)
          } else if (next.length >= max) {
            // 가장 오래된 것 가운데 지금 없는 것을 버린다. 모두 지금 있으면 더하지 않는다(읽을 때마다 바꾸지 않게)
            const old = next.findIndex((one) => !now.has(one.files[0]))
            if (old < 0) continue
            next.splice(old, 1)
          }
          next.push(stack)
          changed = true
        }
        if (changed) await save(serverId, next)
      })
    },

    /** [목록에서 삭제] */
    remove(serverId: string, file: string, server?: string): Promise<void> {
      return queue.run(async () => {
        const rest = list(serverId).filter((one) => one.files[0] !== file || (server !== undefined && one.server !== undefined && one.server !== server))
        if (rest.length !== list(serverId).length) await save(serverId, rest)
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

export type KnownStacks = ReturnType<typeof createKnownStacks>
