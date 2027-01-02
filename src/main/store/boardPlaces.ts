// 판에서 옮긴 자리. 서버마다 영역과 칸의 자리를 이 PC에 둔다. 화면에서 온 값이라 모양과 크기를 보고 적는다
import type { BoardPlaces, BoardPoint } from '../../shared/models/containers'
import { isRecord, JsonDoc, type Report } from './jsonDoc'
import { Queue } from './queue'

/** [key, x, y, 마지막으로 본 때] */
type Item = [string, number, number, number]

interface Saved {
  /** 적은 때의 서버(주소, 계정, 호스트 키). 지금과 다르면 쓰지 않는다 */
  server: string
  areas: Item[]
  cards: Item[]
}

/** 자리의 수가 이보다 멀면 우리 화면에서 온 것이 아니다 */
const FAR = 1_000_000
const KEY_MAX_CHARS = 1_000

const near = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= FAR
const key = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= KEY_MAX_CHARS
const item = (raw: unknown): raw is Item => Array.isArray(raw) && raw.length === 4 && key(raw[0]) && near(raw[1]) && near(raw[2]) && typeof raw[3] === 'number' && Number.isSafeInteger(raw[3])
const saved = (raw: unknown): raw is Saved => isRecord(raw) && typeof raw['server'] === 'string' && Array.isArray(raw['areas']) && raw['areas'].every(item) && Array.isArray(raw['cards']) && raw['cards'].every(item)

/** 화면이 보낸 것. 하나라도 이상하면 통째로 버린다 */
export function boardPlacesOf(value: unknown, max: number): BoardPlaces | undefined {
  if (!isRecord(value) || !isRecord(value['areas']) || !isRecord(value['cards'])) return undefined
  const areas = Object.entries(value['areas'])
  const cards = Object.entries(value['cards'])
  if (areas.length + cards.length > max) return undefined
  const fine = ([name, at]: [string, unknown]): boolean => key(name) && Array.isArray(at) && at.length === 2 && near(at[0]) && near(at[1])
  if (![...areas, ...cards].every(fine)) return undefined
  return { areas: Object.fromEntries(areas) as Record<string, BoardPoint>, cards: Object.fromEntries(cards) as Record<string, BoardPoint> }
}

export function createBoardPlaces({ path, max, report, now = Date.now }: { path: string; max: number; report: Report; now?: () => number }) {
  const doc = new JsonDoc<Record<string, Saved>>({
    path,
    version: 1,
    parse: (raw) => (isRecord(raw['servers']) ? Object.fromEntries(Object.entries(raw['servers']).filter((entry): entry is [string, Saved] => saved(entry[1]))) : null),
    serialize: (servers) => ({ servers }),
    fallback: () => ({}),
    startNote: '판은 자동 배치로 시작해요'
  })
  doc.load(report)
  const queue = new Queue()
  const own = (serverId: string, server: string): Saved | undefined => {
    const found = Object.hasOwn(doc.data, serverId) ? doc.data[serverId] : undefined
    return found?.server === server ? found : undefined
  }
  const drop = async (serverId: string): Promise<void> => {
    if (!Object.hasOwn(doc.data, serverId)) return
    const { [serverId]: _, ...rest } = doc.data
    await doc.save(rest)
  }

  return {
    load(serverId: string, server: string): BoardPlaces {
      const found = own(serverId, server)
      const record = (items: readonly Item[] = []): Record<string, BoardPoint> => Object.fromEntries(items.map(([name, x, y]) => [name, [x, y] as const]))
      return { areas: record(found?.areas), cards: record(found?.cards) }
    },

    /** 받은 것을 앞의 것에 얹는다. 지금 없는 것의 자리도 남는다. null은 [자동 배치] */
    save(serverId: string, server: string, places: BoardPlaces | null): Promise<void> {
      return queue.run(async () => {
        if (places === null) return drop(serverId)
        const before = own(serverId, server)
        const seen = now()
        const merge = (items: readonly Item[] = [], next: Record<string, BoardPoint>): Item[] => [...items.filter(([name]) => !Object.hasOwn(next, name)), ...Object.entries(next).map(([name, [x, y]]): Item => [name, x, y, seen])]
        const areas = merge(before?.areas, places.areas)
        const cards = merge(before?.cards, places.cards)
        // 넘으면 본 지 가장 오래된 것부터 버린다
        const over = areas.length + cards.length - max
        if (over > 0) {
          const old = new Set([...areas, ...cards].sort((a, b) => a[3] - b[3]).slice(0, over))
          await doc.save({ ...doc.data, [serverId]: { server, areas: areas.filter((one) => !old.has(one)), cards: cards.filter((one) => !old.has(one)) } })
        } else await doc.save({ ...doc.data, [serverId]: { server, areas, cards } })
      })
    },

    /** 서버를 목록에서 지웠다 */
    forget(serverId: string): Promise<void> {
      return queue.run(() => drop(serverId))
    }
  }
}

export type BoardPlacesStore = ReturnType<typeof createBoardPlaces>
