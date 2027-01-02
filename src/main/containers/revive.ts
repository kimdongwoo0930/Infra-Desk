// [다시 켜기]: 서버에서 compose 파일을 찾고 기억한 것과 합쳐 목록을 만든다. 화면에는 줄마다 번호를 주고,
// 띄울 때는 그 번호의 파일로 한다(target). 찾는 것은 화면이 시킬 때만, 한 서버에 한 번에 하나. Electron을 가져오지 않는다
import { fullImageName } from '../../shared/rules/imageRef'
import type { ImageList, ReviveList, RunOpened, RunResult, RunSpec } from '../../shared/models/containers'
import { IMAGE_REF } from '../../shared/rules/imageRef'
import { checkRun, runLine, usedEnv } from '../../shared/rules/runSpec'
import { fromImage, fromRemoved, type Filled } from './runForm'
import { composeFindScript, readFound } from '../commands/containers/common/composeFind'
import type { FindPlaces } from '../commands/containers/places'
import type { KnownStacks } from '../store/knownStacks'
import type { RemovedContainers } from '../store/removedContainers'
import { mergeRevive, stackOfRemoved, type ReviveEntry } from './reviveList'
import type { ImageInfo } from './tool'
import type { ContainersWatch } from './watch'

const RUN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

export interface ReviveOptions {
  watch: () => Pick<ContainersWatch, 'view' | 'serverKey' | 'compose' | 'run'> | undefined
  known: Pick<KnownStacks, 'list' | 'remove'>
  removed: Pick<RemovedContainers, 'list' | 'remove'>
  /** 기본값이 없다. 시험은 늘 임시 폴더를 준다 */
  places: (serverId: string) => FindPlaces
  /** 그 파일로 띄우는 중이거나 결과가 남은 스택의 이름 */
  ran?: (serverId: string, file: string) => string | undefined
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
  /** 번호 → 칸을 열 때의 이미지. 그사이 같은 이름의 기록이 바뀌면 다른 이미지가 된다 */
  opened: Map<number, string>
  /** 번호 → 띄웠는데 바로 꺼진 것의 컨테이너 번호 */
  crashed: Map<number, string>
}

export function createRevive({ watch, known, removed, places, ran }: ReviveOptions) {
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
    if (mine?.server !== server) looked.set(id, (mine = { server, numbers: new Map(), found: [], missing: new Set(), images: new Map(), opened: new Map(), crashed: new Map() }))
    return mine
  }

  /** 그 서버에서 기억한 것만. 주소·계정·호스트 키가 바뀌면 앞의 것은 두고 보이지 않는다(없는 것은 0.0.6의 기록) */
  const here = <T extends { server?: string }>(mine: Looked, all: readonly T[]): T[] => all.filter((one) => one.server === undefined || one.server === mine.server)
  const knownOf = (id: string, mine: Looked) => here(mine, known.list(id))
  const removedOf = (id: string, mine: Looked) => here(mine, removed.list(id))
  const mineRemoved = (mine: Looked, one: { server?: string }): boolean => one.server === undefined || one.server === mine.server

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
        // 같은 이름의 새것을 받으면 돌던 것은 옛 이미지에 남는다
        const stale = containers.filter((one) => one.imageId !== undefined && one.imageId !== image.id && (one.state === 'running' || one.state === 'restarting' || one.state === 'paused') && fullImageName(one.image) === fullImageName(name))
        return { at, name, size: image.size, ...(image.createdAt !== undefined && { createdAt: image.createdAt }), usedBy: containers.filter((one) => one.imageId === image.id).map((one) => one.name), ...(stale.length && { stale: stale.map((one) => ({ name: one.name, ...(one.compose && { compose: true as const }) })) }) }
      })
    )
    return { state: 'ok', images, unnamed: got.images.filter((image) => image.names.length === 0).length, ...(got.more && { more: true as const }) }
  }

  const merged = (id: string, mine: Looked) => mergeRevive({ known: knownOf(id, mine), removed: removedOf(id, mine), containers: watch()?.view(id).containers ?? [], found: mine.found, missing: mine.missing })

  function list(id: string): ReviveList {
    const mine = of(id)
    if (!mine) return { files: [], removed: [] }
    const got = merged(id, mine)
    const at = (file: string): number => numberOf(mine, file)
    return {
      files: got.files.map(({ entry: _, ...row }) => {
        // 처음 띄우는 파일은 이름을 몰라 상태를 못 찾는다
        const project = row.project ?? ran?.(id, row.files[0]!)
        return { at: at(row.files[0]!), ...row, ...(project !== undefined && { project, name: project }) }
      }),
      removed: got.removed.map((row) => ({ at: at(row.file), ...row })),
      ...(got.runs.length > 0 && { runs: got.runs.map((row) => ({ at: at(`run:${row.name}`), ...row })) }),
      ...(mine.searched && { searched: mine.searched })
    }
  }

  async function search(id: string, mine: Looked): Promise<ReviveList> {
    const reader = watch()?.compose(id)
    const asked = [...new Set([...knownOf(id, mine), ...removedOf(id, mine).flatMap((one) => stackOfRemoved(one) ?? [])].flatMap((stack) => stack.files))].filter((path) => path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path))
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

  /** 번호가 가리키는 이름: 'run:…'(지운 것), 'image:…'(이미지) */
  const keyAt = (mine: Looked, at: number): string | undefined => [...mine.numbers].find(([, number]) => number === at)?.[0]

  /** 칸을 채울 것. 화면은 번호만 보내고 이미지는 여기서 정한다 */
  function filled(id: string, mine: Looked, at: number): Filled | undefined {
    const key = keyAt(mine, at)
    const containers = watch()?.view(id).containers ?? []
    if (key?.startsWith('run:')) {
      const record = removedOf(id, mine).filter((one) => !one.compose && one.name === key.slice(4)).sort((a, b) => b.removedAt - a.removedAt)[0]
      return record && fromRemoved(record)
    }
    const image = mine.images.get(at)
    return image && fromImage(image.name, image.image, containers)
  }

  /** 이미지를 읽는다. 읽는 중이면 그 답을 같이 받는다 */
  const read = (id: string, mine: Looked): Promise<ImageList> =>
    (mine.reading ??= readImages(id, mine)
      .catch(failed)
      .finally(() => delete mine.reading))

  /** 칸의 이미지가 마지막으로 읽은 것에 없으면 새로 읽고 다시 본다: 그사이 지워졌다가 받았을 수 있다.
   *  번호는 이름마다 하나라 받은 것의 ID가 달라도 같은 번호다 */
  async function refilled(id: string, mine: Looked, at: number): Promise<Filled | undefined> {
    const now = filled(id, mine, at)
    if (now || !keyAt(mine, at)?.startsWith('image:')) return now
    // 받기 전에 시작한 읽기는 기다리고, 그래도 없으면 한 번 더
    await mine.reading
    return filled(id, mine, at) ?? (await read(id, mine), filled(id, mine, at))
  }

  /** 칸을 연다. 서버에 있는지 확인할 수 있는 것을 묻는다. again은 열린 칸의 확인을 다시 읽는 것 */
  async function form(id: string, at: number, again = false): Promise<RunOpened> {
    const mine = of(id)
    const draft = mine && (await refilled(id, mine, at))
    const reader = watch()?.compose(id)
    if (!mine || !draft || !reader) return { state: 'failed' }
    const usable = IMAGE_REF.test(draft.image)
    const named = RUN_NAME.test(draft.name)
    const volumes = [...new Set(draft.mounts.map((one) => one.source).filter((source) => RUN_NAME.test(source)))]
    const folders = [...new Set(draft.mounts.map((one) => one.source).filter((source) => source.startsWith('/') && !/[\x00-\x1f\x7f]/.test(source)))]
    const seen = await reader.runLook({ name: named ? draft.name : '', image: usable ? draft.image : 'none', volumes, folders })
    if ('state' in seen) return { state: seen.state }
    if (looked.get(id) !== mine || (again && mine.opened.get(at) !== draft.image)) return { state: 'failed' }
    mine.opened.set(at, draft.image)
    const pick = (names: string[], found: Map<number, boolean>): Record<string, boolean> => Object.fromEntries(names.flatMap((name, i) => (found.has(i) ? [[name, found.get(i)!]] : [])))
    const networks = [...new Set([...draft.networks, ...(watch()?.view(id).containers ?? []).flatMap((c) => c.networks)])].filter((name) => RUN_NAME.test(name) && !['bridge', 'host', 'none'].includes(name))
    return {
      state: 'ok',
      draft: {
        ...draft,
        at,
        networkOptions: networks.sort(),
        check: {
          ...(seen.nameTaken !== undefined && { nameTaken: seen.nameTaken }),
          ...((!usable || seen.imageMissing !== undefined) && { imageMissing: !usable || seen.imageMissing! }),
          volumes: pick(volumes, seen.volumes),
          folders: pick(folders, seen.folders)
        }
      }
    }
  }

  /** 만들기 전에 서버에 없는 폴더가 있는지 한 번 더. 확인하지 못하면 docker의 말에 맡긴다 */
  async function goneFolders(id: string, image: string, spec: RunSpec): Promise<Record<string, string>> {
    const asked = spec.mounts.flatMap((one, i) => (one.source.startsWith('/') ? [{ i, path: one.source }] : []))
    const seen = asked.length > 0 ? await watch()?.compose(id)?.runLook({ name: '', image, volumes: [], folders: asked.map((one) => one.path) }) : undefined
    if (!seen || 'state' in seen) return {}
    return Object.fromEntries(asked.flatMap(({ i }, n) => (seen.folders.get(n) === false ? [[`mount.${i}`, '서버에 없는 폴더예요']] : [])))
  }

  /** 보내기. 칸을 다시 확인하고, 이미지는 번호의 것만 쓴다. again은 바로 꺼진 것을 지우고 다시 */
  async function start(id: string, at: number, spec: RunSpec, again = false): Promise<RunResult> {
    const mine = of(id)
    const draft = mine && (await refilled(id, mine, at))
    const found = watch()
    if (!draft || !found) return { state: 'failed', message: '그사이 목록이 바뀌었어요. 다시 열어 주세요' }
    const replace = again ? mine.crashed.get(at) : undefined
    if (mine.opened.get(at) !== draft.image || (again && !replace)) return { state: 'failed', message: '그사이 달라졌어요. 다시 열어 주세요' }
    const errors = checkRun(spec)
    if (Object.keys(errors).length > 0) return { state: 'invalid', errors }
    if (!IMAGE_REF.test(draft.image)) return { state: 'failed', message: '이 이미지는 이름으로 부를 수 없어요' }
    const gone = await goneFolders(id, draft.image, spec)
    if (Object.keys(gone).length > 0) return { state: 'invalid', errors: gone }
    const env = Buffer.from(usedEnv(spec.env).map(({ name, value }) => `${name}=${value}\n`).join(''), 'utf8')
    try {
      // 글을 짓는 쪽에는 값을 넘기지 않는다
      const bare = { ...spec, env: usedEnv(spec.env).map(({ name }) => ({ name, value: '…' })) }
      const result = await found.run(id, { spec: bare, image: draft.image, ...(replace && { replace }) }, env, runLine(bare, draft.image))
      if (result.state === 'exited') mine.crashed.set(at, result.id)
      else if (result.state === 'done') mine.crashed.delete(at)
      return result
    } finally {
      env.fill(0)
    }
  }

  /** 번호가 가리키는 줄. 모르는 번호(서버가 바뀜, 지운 것)면 없다 */
  function target(id: string, at: number): ReviveEntry | undefined {
    const mine = of(id)
    const path = mine && keyAt(mine, at)
    return path === undefined ? undefined : merged(id, mine!).files.find((row) => row.files[0] === path)?.entry
  }

  /** [이미지 받기]: 번호의 줄(이미지, 지운 컨테이너)이 쓰는 이름 */
  function imageAt(id: string, at: number): string | undefined {
    const mine = of(id)
    return mine && (mine.opened.get(at) ?? filled(id, mine, at)?.image)
  }

  return {
    list,
    target,
    form,
    start,
    imageAt,
    /** 서버의 이미지를 읽는다. 읽는 중이면 그 답을 같이 받는다 */
    images(id: string): Promise<ImageList> {
      const mine = of(id)
      return mine ? read(id, mine) : Promise.resolve(failed())
    },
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
      const mine = of(id)
      const key = mine && keyAt(mine, at)
      if (key?.startsWith('run:')) return removed.remove(id, (one) => mineRemoved(mine!, one) && !one.compose && one.name === key.slice(4))
      const entry = target(id, at)
      if (!entry) return
      const file = entry.files[0]!
      if (service !== undefined) return removed.remove(id, (one) => mineRemoved(mine!, one) && one.compose?.project === entry.project && one.compose?.service === service)
      await known.remove(id, file, mine!.server)
      await removed.remove(id, (one) => mineRemoved(mine!, one) && one.compose?.files[0] === file)
      of(id)?.missing.delete(file)
    }
  }
}

export type Revive = ReturnType<typeof createRevive>
