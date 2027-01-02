// [다시 켜기]: 서버에서 compose 파일을 찾고 기억한 것과 합쳐 목록을 만든다. 화면에는 줄마다 번호를 주고,
// 띄울 때는 그 번호의 파일로 한다(target). 찾는 것은 화면이 시킬 때만, 한 서버에 한 번에 하나. Electron을 가져오지 않는다
import type { ImageList, ReviveList } from '../../shared/models/containers'
import { composeFindScript, readFound } from '../commands/containers/common/composeFind'
import type { FindPlaces } from '../commands/containers/places'
import type { KnownStacks } from '../store/knownStacks'
import type { RemovedContainers } from '../store/removedContainers'
import { mergeRevive, stackOfRemoved, type ReviveEntry } from './reviveList'
import type { ImageInfo } from './tool'
import type { ContainersWatch } from './watch'

export interface ReviveOptions {
  watch: () => Pick<ContainersWatch, 'view' | 'serverKey' | 'compose'> | undefined
  known: Pick<KnownStacks, 'list' | 'remove'>
  removed: Pick<RemovedContainers, 'list' | 'remove'>
  /** 기본값이 없다. 시험은 늘 임시 폴더를 준다 */
  places: (serverId: string) => FindPlaces
}

interface Looked {
  /** 주소·계정·호스트 키. 바뀌면 버린다 */
  server: string
  /** 첫 파일 → 번호 */
  numbers: Map<string, number>
  found: string[]
  missing: Set<string>
  searched?: ReviveList['searched']
  searching?: Promise<ReviveList>
  /** 번호 → 마지막으로 읽은 이미지의 이름 하나 */
  images: Map<number, { name: string; image: ImageInfo }>
  reading?: Promise<ImageList>
}

export function createRevive({ watch, known, removed, places }: ReviveOptions) {
  const looked = new Map<string, Looked>()
  /** 서버가 바뀌어도 앞의 번호를 다시 쓰지 않는다 */
  let last = 0

  function of(id: string): Looked | undefined {
    const server = watch()?.serverKey(id)
    if (server === undefined) {
      looked.delete(id)
      return undefined
    }
    let mine = looked.get(id)
    if (mine?.server !== server) looked.set(id, (mine = { server, numbers: new Map(), found: [], missing: new Set(), images: new Map() }))
    return mine
  }

  const numberOf = (mine: Looked, key: string): number => mine.numbers.get(key) ?? (mine.numbers.set(key, ++last), last)

  const failed = (): ImageList => ({ state: 'failed', images: [], unnamed: 0 })

  async function readImages(id: string, mine: Looked): Promise<ImageList> {
    const got = await watch()?.compose(id)?.images()
    // 그사이 서버가 바뀌었으면 버린다
    if (!got || looked.get(id) !== mine) return failed()
    const containers = watch()?.view(id).containers ?? []
    mine.images = new Map()
    const images = got.images.flatMap((image) =>
      image.names.map((name) => {
        const at = numberOf(mine, `image:${name}`)
        mine.images.set(at, { name, image })
        return { at, name, size: image.size, ...(image.createdAt !== undefined && { createdAt: image.createdAt }), usedBy: containers.filter((one) => one.imageId === image.id).map((one) => one.name) }
      })
    )
    return { state: 'ok', images, unnamed: got.images.filter((image) => image.names.length === 0).length, ...(got.more && { more: true as const }) }
  }

  const merged = (id: string, mine: Looked) => mergeRevive({ known: known.list(id), removed: removed.list(id), containers: watch()?.view(id).containers ?? [], found: mine.found, missing: mine.missing })

  function list(id: string): ReviveList {
    const mine = of(id)
    if (!mine) return { files: [], removed: [] }
    const got = merged(id, mine)
    const at = (file: string): number => numberOf(mine, file)
    return {
      files: got.files.map(({ entry: _, ...row }) => ({ at: at(row.files[0]!), ...row })),
      removed: got.removed.map((row) => ({ at: at(row.file), ...row })),
      ...(mine.searched && { searched: mine.searched })
    }
  }

  async function search(id: string, mine: Looked): Promise<ReviveList> {
    const reader = watch()?.compose(id)
    const asked = [...new Set([...known.list(id), ...removed.list(id).flatMap((one) => stackOfRemoved(one) ?? [])].flatMap((stack) => stack.files))].filter((path) => path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path))
    const answer = await reader?.find(composeFindScript(places(id), asked))
    const got = answer === undefined ? undefined : readFound(answer)
    // 그사이 서버가 바뀌었으면 버린다
    if (looked.get(id) !== mine) return list(id)
    if (got) {
      mine.found = got.files
      mine.missing = new Set(got.missing.flatMap((i) => asked[i] ?? []))
    }
    mine.searched = !got ? 'failed' : got.more ? 'more' : 'done'
    return list(id)
  }

  /** 번호가 가리키는 줄. 모르는 번호(서버가 바뀜, 지운 것)면 없다 */
  function target(id: string, at: number): ReviveEntry | undefined {
    const mine = of(id)
    const path = mine && [...mine.numbers].find(([, number]) => number === at)?.[0]
    return path === undefined ? undefined : merged(id, mine!).files.find((row) => row.files[0] === path)?.entry
  }

  return {
    list,
    target,
    /** 서버의 이미지를 읽는다. 읽는 중이면 그 답을 같이 받는다 */
    images(id: string): Promise<ImageList> {
      const mine = of(id)
      if (!mine) return Promise.resolve(failed())
      return (mine.reading ??= readImages(id, mine)
        .catch(failed)
        .finally(() => delete mine.reading))
    },
    /** 번호가 가리키는 이미지. 마지막으로 읽은 것만 */
    image: (id: string, at: number): { name: string; image: ImageInfo } | undefined => of(id)?.images.get(at),
    /** 첫 파일이 path인 줄. 없으면 undefined */
    entry(id: string, path: string): ReviveEntry | undefined {
      const mine = of(id)
      return mine && merged(id, mine).files.find((row) => row.files[0] === path)?.entry
    },

    /** 찾아서 돌려준다. 찾는 중이면 그 답을 같이 받는다 */
    find(id: string): Promise<ReviveList> {
      const mine = of(id)
      if (!mine) return Promise.resolve({ files: [], removed: [], searched: 'failed' })
      return (mine.searching ??= search(id, mine)
        .catch(() => {
          mine.searched = 'failed'
          return list(id)
        })
        .finally(() => delete mine.searching))
    },

    /** [목록에서 삭제]. 기록만 지운다. service를 주면 지운 컨테이너의 줄, 아니면 파일의 줄 */
    async forget(id: string, at: number, service?: string): Promise<void> {
      const entry = target(id, at)
      if (!entry) return
      const file = entry.files[0]!
      if (service !== undefined) return removed.remove(id, (one) => one.compose?.project === entry.project && one.compose?.service === service)
      await known.remove(id, file)
      await removed.remove(id, (one) => one.compose?.files[0] === file)
      const mine = of(id)
      mine?.missing.delete(file)
    }
  }
}

export type Revive = ReturnType<typeof createRevive>
