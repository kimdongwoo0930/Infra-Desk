// 이미지 받기 하나하나. 서버·이름마다 한 번에 하나. 탭 이동, 잠금, 창 새로 고침으로 그만두지 않는다
import type { PullRun, PullStarted, Resumed } from '../../shared/models/containers'
import { IMAGE_REF } from '../../shared/rules/imageRef'
import { collect, createDetached, realClock, type JobClock, type Lines } from './detached'
import { troubleOf } from './troubles'
import type { ContainersWatch } from './watch'

export interface PullsOptions {
  watch: () => Pick<ContainersWatch, 'compose' | 'serverKey'> | undefined
  changed: (serverId: string, run: PullRun) => void
  clock?: JobClock
}

const UNSEEN = '끝났는지 몰라요. 이미지 목록에서 확인해 주세요'
const WORDS: Record<string, string> = { untrusted: '이 서버의 docker는 관리자 권한으로 부를 수 없어요', notemp: '서버에 임시 파일을 만들지 못했어요' }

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
    try {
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
          finish(end, root) {
            delete run.lost
            run.status = !end || 'unseen' in end ? 'unknown' : 'code' in end && end.code === 0 ? 'done' : 'failed'
            const message = run.status === 'unknown' ? UNSEEN : end && 'word' in end ? (WORDS[end.word] ?? '받지 못했어요') : run.status === 'failed' ? (troubleOf(into.lines, root) ?? into.lines.at(-1) ?? '받지 못했어요') : undefined
            if (message !== undefined) run.message = message
            tell()
          }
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
  }

  return {
    start,
    /** 지금의 서버에서 받은 것 */
    list(id: string): PullRun[] {
      const server = watch()?.serverKey(id)
      return [...runs].filter(([key, one]) => key.startsWith(`${id}\n`) && one.server === server).map(([, one]) => ({ ...one.run }))
    },
    resume: (id: string, image: string): Promise<Resumed> => detached.resume(keyOf(id, image)),
    sync: (): void => detached.sync()
  }
}

export type Pulls = ReturnType<typeof createPulls>
