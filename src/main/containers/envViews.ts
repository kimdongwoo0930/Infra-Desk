// 환경변수. 값은 main에서 가린 뒤 화면으로 보낸다. 눈 단추로 볼 수 있는 값만 그 창의 탭이 열려 있는 동안 메모리에 두고,
// 닫기·잠금·잠자기·끊김에 지운다. 늘 가리는 것의 값은 두지도 않는다. 어떤 기록에도 남기지 않는다. Electron을 가져오지 않는다
import type { EnvOpened, EnvRow } from '../../shared/models/containers'
import { alwaysMasked } from '../../shared/rules/env'
import { printable } from '../../shared/rules/text'
import { containerEnvMax, containerEnvValueMaxChars, containerNameMaxChars } from '../config/containers'
import type { ContainersWatch } from './watch'

export interface EnvViewDeps {
  read: ContainersWatch['env']
  /** 설정 containers.maskEnv */
  mask: () => boolean
}

interface Held {
  serverId: string
  containerId: string
  /** 줄의 차례 → 눈 단추로 볼 값. 거른 뒤의 이름은 겹칠 수 있다 */
  values: Map<number, string>
}

export function createEnvViews({ read, mask }: EnvViewDeps) {
  const held = new Map<number, Held>()

  function close(owner: number): void {
    held.get(owner)?.values.clear()
    held.delete(owner)
  }

  return {
    async open(owner: number, serverId: string, containerId: string): Promise<EnvOpened> {
      close(owner)
      const mine: Held = { serverId, containerId, values: new Map() }
      held.set(owner, mine)
      const got = await read(serverId, containerId, () => held.get(owner) === mine)
      // 읽는 사이에 닫았거나 잠갔다
      if (held.get(owner) !== mine) return { state: 'failed', why: 'lost' }
      if (got.state !== 'ok') {
        close(owner)
        return got
      }
      const image = new Map(got.image)
      // 같은 이름이 둘이면 docker처럼 뒤의 것
      const own = [...new Map(got.env)]
      const rows = own.slice(0, containerEnvMax).map(([name, value], at): EnvRow => {
        const shownName = printable(name.slice(0, containerNameMaxChars))
        const source = image.get(name) === value ? 'image' : got.compose ? 'compose' : 'run'
        // 안 보이는 글자를 끼운 이름(TO\u200bKEN)도 거른 이름으로 한 번 더 본다
        if (alwaysMasked(name, value) || alwaysMasked(shownName, value)) return { at, name: shownName, source, revealable: false }
        const long = value.length > containerEnvValueMaxChars
        const kept = long ? value.slice(0, containerEnvValueMaxChars) : value
        const cut = long && { cut: true as const }
        if (!mask()) return { at, name: shownName, source, revealable: false, value: kept, ...cut }
        mine.values.set(at, kept)
        return { at, name: shownName, source, revealable: true, ...cut }
      })
      return { state: 'ok', rows, ...(own.length > containerEnvMax && { capped: true as const }) }
    },

    reveal(owner: number, serverId: string, containerId: string, at: number): string | undefined {
      const mine = held.get(owner)
      return mine && mine.serverId === serverId && mine.containerId === containerId ? mine.values.get(at) : undefined
    },

    close,

    /** 그 서버의 것(끊김), 안 주면 모두(잠금·잠자기) */
    clear(serverId?: string): void {
      for (const [owner, one] of [...held]) if (serverId === undefined || one.serverId === serverId) close(owner)
    }
  }
}

export type EnvViews = ReturnType<typeof createEnvViews>
