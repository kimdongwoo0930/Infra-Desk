// 서버에 남긴 우리 임시 파일과 폴더를 적어 두었다가 치운다
import type { Server } from '../../../../shared/models/server'
import { boundTo, sameBound, type Bound } from '../../files/bound'
import { attrsOf, whole } from '../../files/list'
import { removeTemp } from '../../files/save'
import type { Session } from '../../files/session'
import { S_IFDIR } from '../download/scan'
import type { DataService } from '../../../store/dataService'
import type { KeptTemps } from './plan'
import { uploadError, UploadError } from './file'
import { removeFolder, tempName, typeOf } from './remote'

export function createTemps(data: DataService) {
  /** 지우지 못한 우리 임시 파일과, 다 쓴 우리 임시 폴더. 그 서버의 다음 전송 연결에서 지운다 */
  const left = new Map<string, Map<string, Bound>>()
  const spent = new Map<string, Map<string, Bound>>()
  const note = (map: Map<string, Map<string, Bound>>, serverId: string, path: string, bound: Bound): void => {
    const paths = map.get(serverId) ?? new Map<string, Bound>()
    map.set(serverId, paths.set(path, bound))
  }
  const remember = (serverId: string, path: string, bound: Bound): void => note(left, serverId, path, bound)

  /**
   * 안 끝난 줄이 쓰는 덮어쓰기 폴더. 지금은 지우지 않는다(tidy는 spent만 본다).
   * 같이 적어 두어, 그대로 꺼지면 다음에 켰을 때 spent가 된다
   */
  const using = new Map<string, Map<string, Bound>>()

  async function tidy(server: Server, session: Session): Promise<void> {
    const each = async (paths: Map<string, Bound> | undefined, remove: (path: string) => Promise<boolean>): Promise<void> => {
      for (const [path, bound] of [...(paths ?? [])]) if (!session.dead && sameBound(bound, boundTo(server)) && (await remove(path))) paths!.delete(path)
    }
    // 파일 먼저, 그다음 빈 폴더
    await each(left.get(server.id), (path) => removeTemp(session, path))
    await each(spent.get(server.id), (path) => removeFolder(session, path))
  }

  /**
   * 덮어쓰기의 임시 파일을 두는, 나만 들어가는 폴더. 올릴 맨 위 폴더 안에 만든다
   * (남이 쓸 수 있는 폴더에서도 그 안의 것은 바꿔치기할 수 없다. commands/files/common/replace.ts)
   */
  async function privateFolder(session: Session, server: Server, bound: Bound, root: string): Promise<string> {
    const path = tempName(root)
    note(using, server.id, path, bound)
    try {
      await session.mkdirWith(path, 0o700)
      const attrs = await session.lstat(path)
      if (typeOf(attrs) !== S_IFDIR || (whole(attrsOf(attrs)['mode'], 0xffff) & 0o077) !== 0) throw new UploadError('exposed')
      return path
    } catch (error) {
      using.get(server.id)?.delete(path)
      if (!(await removeFolder(session, path))) note(spent, server.id, path, bound)
      throw uploadError(session, error)
    }
  }


  /** 이 줄이 쓰는 폴더 */
  const use = (serverId: string, path: string, bound: Bound): void => note(using, serverId, path, bound)
  /** 다 쓴 폴더. 비었으면 다음에 지운다 */
  const done = (serverId: string, path: string, bound: Bound): void => {
    using.get(serverId)?.delete(path)
    note(spent, serverId, path, bound)
  }

  return {
    remember,
    use,
    done,
    spend: (serverId: string, path: string, bound: Bound): void => note(spent, serverId, path, bound),
    tidy,
    privateFolder,
    /** 그 서버에 지울 것을 적어 둔 게 있다 */
    leftOn: (serverId: string): boolean => Boolean(left.get(serverId)?.size || spent.get(serverId)?.size),
    /** 적어 둘 것. 지운 서버의 것은 뺀다 */
    kept(): Pick<KeptTemps, 'left' | 'spent'> {
      const entries = (map: Map<string, Map<string, Bound>>): KeptTemps['left'] => [...map].filter(([serverId, paths]) => paths.size && data.servers.get(serverId)).map(([serverId, paths]) => [serverId, [...paths]])
      return { left: entries(left), spent: [...entries(spent), ...entries(using)] }
    },
    restore(saved: Pick<KeptTemps, 'left' | 'spent'>): void {
      for (const [serverId, paths] of saved.left) for (const [path, bound] of paths) remember(serverId, path, bound)
      for (const [serverId, paths] of saved.spent) for (const [path, bound] of paths) note(spent, serverId, path, bound)
    }
  }
}

export type Temps = ReturnType<typeof createTemps>
