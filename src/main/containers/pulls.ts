// 이미지 받기 하나하나. 서버·이름마다 한 번에 하나. 탭 이동, 잠금, 창 새로 고침으로 그만두지 않는다
import { sameServerKey } from '../ssh/files/bound'
import type { PullRun, PullStarted, Resumed } from '../../shared/models/containers'
import { fullImageName, IMAGE_REF } from '../../shared/rules/imageRef'
import { collect, createDetached, realClock, type Job, type JobClock, type Lines } from './detached'
import { troubleOf } from './troubles'
import type { ContainerReader } from './reader'
import type { ContainersWatch } from './watch'

export interface PullsOptions {
  watch: () => Pick<ContainersWatch, 'compose' | 'serverKey'> | undefined
  changed: (serverId: string, run: PullRun) => void
  clock?: JobClock
}

const UNSEEN = '끝났는지 몰라요. 이미지 목록에서 확인해 주세요'
const WORDS: Record<string, string> = { untrusted: '이 서버의 docker는 관리자 권한으로 부를 수 없어요', notemp: '서버에 임시 파일을 만들지 못했어요' }

/** 서버에서 그 이름이 가리키는 이미지의 번호. 없으면 '', 읽지 못했으면 undefined */
async function imageOf(reader: ContainerReader | undefined, image: string): Promise<string | undefined> {
  const got = await reader?.images().catch(() => undefined)
  if (!got) return undefined
  const found = got.images.find((one) => one.names.some((name) => fullImageName(name) === fullImageName(image)))
  return found?.id ?? (got.more ? undefined : '')
}

export function createPulls({ watch, changed, clock = realClock }: PullsOptions) {
  const runs = new Map<string, { run: PullRun; server: string }>()
  const detached = createDetached({ watch, clock })
  const starting = new Set<string>()
  const keyOf = (id: string, image: string): string => `${id}\n${image}`

  async function start(id: string, image: string): Promise<PullStarted> {
    const key = keyOf(id, image)
    if (!IMAGE_REF.test(image) || image.startsWith('sha256:')) return { state: 'failed' }
    if (starting.has(key) || runs.get(key)?.run.status === 'running') return { state: 'busy' }
    const server = watch()?.serverKey(id)
    const reader = watch()?.compose(id)
    if (!reader || server === undefined) return { state: 'failed' }
    starting.add(key)
    const run: PullRun = { image, status: 'running' }
    const into: Lines = { lines: [], dropped: 0 }
    const tell = (): void => {
      const line = into.lines.at(-1)
      if (line !== undefined) run.line = line
      changed(id, { ...run })
    }
    const out = collect(into, tell, clock)
    let before: string | undefined
    try {
      before = await imageOf(reader, image)
      const got = await reader.pull(image, out.data)
      if (got.state !== 'started') return got
      runs.set(key, { run, server })
      out.push()
      detached.follow(
        key,
        {
          serverId: id,
          server,
          into,
          changed: tell,
          lost(state) {
            if (state) run.lost = state
            else delete run.lost
            tell()
          },
          finish: (end, root) => void finish(end, root).catch(() => {})
        },
        got,
        out
      )
      return { state: 'started' }
    } catch {
      return { state: 'failed' }
    } finally {
      starting.delete(key)
    }

    async function finish(end: Parameters<Job['finish']>[0], root: boolean): Promise<void> {
      delete run.lost
      const status = !end || 'unseen' in end ? 'unknown' : 'code' in end && end.code === 0 ? 'done' : 'failed'
      if (status === 'done' && before !== undefined) {
        const after = await imageOf(watch()?.compose(id, true), image)
        if (after) run.same = after === before
      }
      run.status = status
      const message = run.status === 'unknown' ? UNSEEN : end && 'word' in end ? (WORDS[end.word] ?? '받지 못했어요') : run.status === 'failed' ? (troubleOf(into.lines, root) ?? into.lines.at(-1) ?? '받지 못했어요') : undefined
      if (message !== undefined) run.message = message
      tell()
    }
  }

  return {
    start,
    /** 지금의 서버에서 받은 것 */
    list(id: string): PullRun[] {
      const server = watch()?.serverKey(id)
      return [...runs].filter(([key, one]) => key.startsWith(`${id}\n`) && sameServerKey(one.server, server)).map(([, one]) => ({ ...one.run }))
    },
    resume: (id: string, image: string): Promise<Resumed> => detached.resume(keyOf(id, image)),
    unlocked: (id: string): void => detached.unlocked(id),
    sync: (): void => detached.sync()
  }
}

export type Pulls = ReturnType<typeof createPulls>
