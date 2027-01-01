// 환경변수. 값은 main에서 가린 뒤 화면으로 보낸다. 눈 단추로 볼 수 있는 값만 그 창의 탭이 열려 있는 동안 메모리에 두고,
// 닫기·잠금·잠자기·끊김에 지운다. 화면이 닫은 것이 아니면 그 창에 알린다. 늘 가리는 것(잠긴 줄)의 값은 확인을 통과한 뒤에야 다시 읽어 정한 시간만 둔다.
// 통과했는지는 여기만 안다. 어떤 기록에도 이름과 값을 남기지 않는다. Electron을 가져오지 않는다
import { containerSecretsMs } from '../../shared/config/containers'
import type { EnvCleared, EnvOpened, EnvRow, SecretsAsk, SecretsOpened } from '../../shared/models/containers'
import { alwaysMasked } from '../../shared/rules/env'
import { printable } from '../../shared/rules/text'
import { containerEnvMax, containerEnvValueMaxChars, containerNameMaxChars } from '../config/containers'
import { sudoMessage } from '../ssh/admin/say'
import type { ContainersWatch } from './watch'

export interface EnvViewDeps {
  read: ContainersWatch['env']
  /** 설정 containers.maskEnv */
  mask: () => boolean
  proof: ContainersWatch['proof']
  /** 명령 기록에 한 줄. name은 컨테이너의 이름 */
  note: (serverId: string, name: string, passed: boolean) => void
  /** main이 지웠다. 화면이 들고 있는 값도 없애게 그 창에 알린다 */
  cleared?: (owner: number, what: EnvCleared) => void
  now?: () => number
  ms?: number
}

interface Held {
  serverId: string
  containerId: string
  /** 줄의 차례 → 눈 단추로 볼 값. 거른 뒤의 이름은 겹칠 수 있다 */
  values: Map<number, string>
  /** 확인을 통과한 뒤의 잠긴 값 */
  secrets: Map<number, string>
  until: number
  timer?: NodeJS.Timeout
  /** 지금 하는 확인. 새로 하거나 그만두면 바뀐다 */
  proving?: symbol
}

type Read = Extract<Awaited<ReturnType<EnvViewDeps['read']>>, { state: 'ok' }>

const FAILED: SecretsOpened = { state: 'failed', message: '확인하지 못했어요. 다시 해 주세요' }
const LOST = '연결이 끊겼어요'

/** 화면에 보낼 줄과, 눈 단추로 볼 값(values)·잠긴 값(secrets) */
function rowsOf(got: Read, masked: boolean) {
  const image = new Map(got.image)
  // 같은 이름이 둘이면 docker처럼 뒤의 것
  const own = [...new Map(got.env)]
  const values = new Map<number, string>()
  const secrets = new Map<number, string>()
  const rows = own.slice(0, containerEnvMax).map(([name, value], at): EnvRow => {
    const shownName = printable(name.slice(0, containerNameMaxChars))
    const source = image.get(name) === value ? 'image' : got.compose ? 'compose' : 'run'
    const long = value.length > containerEnvValueMaxChars
    const kept = long ? value.slice(0, containerEnvValueMaxChars) : value
    const cut = long && { cut: true as const }
    // 안 보이는 글자를 끼운 이름(TO\u200bKEN)도 거른 이름으로 한 번 더 본다
    if (alwaysMasked(name, value) || alwaysMasked(shownName, value)) {
      secrets.set(at, kept)
      return { at, name: shownName, source, revealable: false, locked: true, ...cut }
    }
    if (!masked) return { at, name: shownName, source, revealable: false, value: kept, ...cut }
    values.set(at, kept)
    return { at, name: shownName, source, revealable: true, ...cut }
  })
  return { rows, values, secrets, capped: own.length > containerEnvMax }
}

export function createEnvViews({ read, mask, proof, note, cleared, now = Date.now, ms = containerSecretsMs }: EnvViewDeps) {
  const held = new Map<number, Held>()

  function relock(one: Held): void {
    clearTimeout(one.timer)
    one.secrets.clear()
    one.until = 0
  }

  const tell = (owner: number, { serverId, containerId }: Held, all: boolean): void => cleared?.(owner, { serverId, containerId, all })

  /** 정한 시간이 지났다 */
  function expire(owner: number, one: Held): void {
    if (!one.until) return
    relock(one)
    tell(owner, one, false)
  }

  function cut(serverId: string, containerId: string): boolean {
    const found = proof(serverId, containerId)
    return 'state' in found && found.state === 'failed' && found.why === 'lost'
  }

  function close(owner: number): void {
    const one = held.get(owner)
    if (one) {
      relock(one)
      one.values.clear()
    }
    held.delete(owner)
  }

  const of = (owner: number, serverId: string, containerId: string): Held | undefined => {
    const one = held.get(owner)
    return one && one.serverId === serverId && one.containerId === containerId ? one : undefined
  }

  return {
    async open(owner: number, serverId: string, containerId: string): Promise<EnvOpened> {
      close(owner)
      const mine: Held = { serverId, containerId, values: new Map(), secrets: new Map(), until: 0 }
      held.set(owner, mine)
      const got = await read(serverId, containerId, () => held.get(owner) === mine)
      // 읽는 사이에 닫았거나 잠갔다
      if (held.get(owner) !== mine) return { state: 'failed', why: 'lost' }
      if (got.state !== 'ok') {
        close(owner)
        return got
      }
      // 잠긴 값은 두지 않는다
      const { rows, values, capped } = rowsOf(got, mask())
      mine.values = values
      return { state: 'ok', rows, ...(capped && { capped: true as const }) }
    },

    /** 잠긴 값을 보려면 무엇을 물을지 */
    async ask(owner: number, serverId: string, containerId: string): Promise<SecretsAsk> {
      const no = (): SecretsAsk => (cut(serverId, containerId) ? 'lost' : 'failed')
      if (!of(owner, serverId, containerId)) return no()
      const found = proof(serverId, containerId)
      if ('state' in found) return no()
      return found.kind().catch((): SecretsAsk => 'failed')
    },

    /**
     * 확인하고, 통과하면 잠긴 값을 서버에서 다시 읽어 ms 동안 둔다. password가 없는 것은 물을 비밀번호가 없는 서버에서만
     * 통과다. password는 부른 쪽이 지운다
     */
    async unlock(owner: number, serverId: string, containerId: string, password?: Buffer): Promise<SecretsOpened> {
      const mine = of(owner, serverId, containerId)
      const lost: SecretsOpened = { state: 'failed', message: LOST }
      if (!mine) return cut(serverId, containerId) ? lost : FAILED
      const found = proof(serverId, containerId)
      if ('state' in found) return cut(serverId, containerId) ? lost : FAILED
      const attempt = (mine.proving = Symbol())
      const wanted = (): boolean => held.get(owner) === mine && mine.proving === attempt
      const refuse = (message?: string): SecretsOpened => {
        note(serverId, found.name, false)
        // 끊겼으면 다시 넣어도 안 된다
        if (cut(serverId, containerId)) return lost
        return message === undefined ? FAILED : { state: 'failed', message }
      }
      try {
        const kind = await found.kind()
        if (kind === 'confirm') {
          if (password) return { state: 'confirm' }
        } else if (!password) return refuse()
        else if ((await found.prove(password, wanted)) === 'noask') return { state: 'confirm' }
      } catch (error) {
        return refuse(wanted() ? sudoMessage(error) : undefined)
      }
      if (!wanted()) return refuse()
      const got = await read(serverId, containerId, wanted, true)
      if (!wanted() || got.state !== 'ok') return refuse()
      const { rows, values, secrets } = rowsOf(got, mask())
      relock(mine)
      mine.values = values
      mine.secrets = secrets
      mine.until = now() + ms
      mine.timer = setTimeout(() => expire(owner, mine), ms)
      mine.timer.unref?.()
      note(serverId, found.name, true)
      return { state: 'ok', rows: rows.map((row) => (row.locked ? { ...row, revealable: true } : row)), ms }
    },

    /** 비밀번호 창을 닫았다 */
    cancel(owner: number): void {
      const one = held.get(owner)
      if (one) one.proving = undefined
    },

    reveal(owner: number, serverId: string, containerId: string, at: number): string | undefined {
      const mine = of(owner, serverId, containerId)
      if (!mine) return undefined
      // 타이머는 잠자기 동안 밀려서 시계도 본다
      if (mine.until && now() >= mine.until) expire(owner, mine)
      return mine.values.get(at) ?? mine.secrets.get(at)
    },

    close,

    /** 그 서버의 것(끊김), 안 주면 모두(잠금·잠자기) */
    clear(serverId?: string): void {
      for (const [owner, one] of [...held]) {
        if (serverId !== undefined && one.serverId !== serverId) continue
        close(owner)
        tell(owner, one, true)
      }
    }
  }
}

export type EnvViews = ReturnType<typeof createEnvViews>
