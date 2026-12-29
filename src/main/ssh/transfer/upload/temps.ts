// 서버에 남긴 우리 임시 파일과 폴더를 적어 두었다가 치운다
import { randomBytes } from 'node:crypto'
import type { Server } from '../../../../shared/models/server'
import { sweepScript } from '../../../commands/files/common/sweep'
import type { Hands } from '../hands'
import { boundTo, sameBound, type Bound } from '../../files/bound'
import { isTempPath, removeTemp } from '../../files/save'
import { attrsOf, FileError, listFolder, whole } from '../../files/list'
import { folderReadMaxMs } from '../../../config/serverFiles'
import { transferMaxEntries } from '../../../config/transfer'
import { joinPath } from '../../../../shared/rules/path'
import type { Session } from '../../files/session'
import { S_IFDIR } from '../download/scan'
import type { DataService } from '../../../store/dataService'
import type { KeptTemps } from './plan'
import { uploadError, UploadError } from './file'
import { parentOf, removeFolder, tempName, typeOf } from './remote'

/** 결과를 못 받은 덮어쓰기. 그 글이 서버에서 아직 도는지 본다 */
export interface Overwriting {
  /** folder에 결과를 못 받은 것이 있다 */
  unsure(folder: string): boolean
  /** folder의 글이 끝났다고 확인했다. 물을 수 없으면 false */
  ended(folder: string): Promise<boolean>
}

export function createTemps(data: DataService, recorded: () => Promise<void>) {
  /** 지우지 못한 우리 임시 파일과, 다 쓴 우리 임시 폴더. 그 서버의 다음 전송 연결에서 지운다 */
  const left = new Map<string, Map<string, Bound>>()
  const spent = new Map<string, Map<string, Bound>>()
  const note = (map: Map<string, Map<string, Bound>>, serverId: string, path: string, bound: Bound): void => {
    const paths = map.get(serverId) ?? new Map<string, Bound>()
    map.set(serverId, paths.set(path, bound))
  }
  const remember = (serverId: string, path: string, bound: Bound): void => note(left, serverId, path, bound)

  /** 지금 만들고 있는 새 파일의 임시 파일. 지금은 지우지 않고, 지울 것(left)으로 같이 적는다 */
  const creating = new Map<string, Map<string, Bound>>()
  /**
   * 만들기 앞서 이름을 적는다. 적히기 전에 만들면 꺼졌을 때 알 길이 없다. 돌려주는 것은 임시 파일이 없어졌거나
   * 줄이 맡은 뒤에 부른다
   */
  async function making(serverId: string, path: string, bound: Bound): Promise<() => void> {
    note(creating, serverId, path, bound)
    await recorded()
    return () => void creating.get(serverId)?.delete(path)
  }

  /**
   * 안 끝난 줄이 쓰는 덮어쓰기 폴더. 지금은 지우지 않는다(tidy는 spent만 본다).
   * 같이 적어 두어, 그대로 꺼지면 다음에 켰을 때 spent가 된다
   */
  const using = new Map<string, Map<string, Bound>>()

  /**
   * 앞선 실행이 쓰던 덮어쓰기 폴더. 마지막으로 적은 뒤에 올린 임시 파일은 목록에 없어서 이름으로 찾는다.
   * keep은 적어 둔 줄이 이어 쓰는 것. 이번 실행은 새 임시 파일을 새 폴더에 만든다
   */
  const orphans = new Map<string, Map<string, Bound>>()
  let keep = new Set<string>()

  /**
   * 해 봤는데 지워지지 않은 것(남긴 새 파일이 든 폴더, 남이 같은 이름으로 만든 것). 이번 실행 동안은 이것 때문에
   * 로그인하지 않는다. 다른 일로 붙었을 때는 다시 해 본다
   */
  const stuck = new Set<string>()
  const stuckKey = (serverId: string, path: string): string => `${serverId}\0${path}`

  const ours = async (session: Session, folder: string): Promise<boolean> => {
    const attrs = await session.lstat(folder)
    return typeOf(attrs) === S_IFDIR && (whole(attrsOf(attrs)['mode'], 0xffff) & 0o077) === 0
  }

  /**
   * root의 손으로 치운다. SFTP로 하나씩 지우면 본 것과 지우는 것 사이에 폴더를 바꿔치기해 링크 너머를 지우게 할 수 있다
   */
  async function sweep(root: Hands, folder: string, names: string[], remove = false): Promise<boolean> {
    const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
    const ran = await root.run(sweepScript({ folder, names, remove, own: isTempPath(folder), uid: root.root!.uid }, marks), { signal: new AbortController().signal, timeoutMs: folderReadMaxMs })
    return ran.ok && ran.stdout.includes(`${marks.done}\n`)
  }

  const removeLeft = (session: Session, path: string, root: Hands | undefined): Promise<boolean> => {
    if (!root) return removeTemp(session, path)
    if (!isTempPath(path)) return Promise.resolve(true)
    return sweep(root, parentOf(path) || '/', [path.slice(path.lastIndexOf('/') + 1)])
  }

  /**
   * 다 쓴 폴더를 지운다. 덮는 글이 서버에서 죽었으면 run이 남아 있다: 끝난 것을 확인하고 지운다.
   * 'running'은 아직 도는 것이라 다음에 다시 한다
   */
  async function removeSpent(session: Session, folder: string, overwriting: Overwriting, root: Hands | undefined): Promise<boolean | 'running'> {
    if (root) {
      if (!isTempPath(folder)) return true
      const left = Boolean(await session.lstat(joinPath(folder, 'run')).catch(() => undefined))
      if (left && !(await overwriting.ended(folder))) return 'running'
      return sweep(root, folder, left ? ['run'] : [], true)
    }
    if (await removeFolder(session, folder)) return true
    const run = joinPath(folder, 'run')
    try {
      if (!(await ours(session, folder)) || !(await session.lstat(run))) return false
    } catch {
      return false
    }
    if (!(await overwriting.ended(folder))) return 'running'
    await session.unlink(run).catch(() => {})
    return removeFolder(session, folder)
  }

  /** 우리만 들어가는 그 폴더에서, 적어 둔 것이 아닌 우리 임시 파일만. .began이 있으면 하나뿐인 새 내용일 수 있어 둔다 */
  async function sweepOrphans(session: Session, folder: string, overwriting: Overwriting, root: Hands | undefined): Promise<boolean> {
    try {
      if (!(await ours(session, folder))) return true
      const { entries, truncated } = await listFolder(session, folder, { entries: transferMaxEntries, ms: folderReadMaxMs, links: 0 })
      const names = new Set(entries.map((entry) => entry.name))
      // run은 덮는 글이 남긴 것. 아직 돌면 그 글이 덮을 임시 파일이 여기 있다
      if ((names.has('run') || overwriting.unsure(folder)) && !(await overwriting.ended(folder))) return false
      let all = !truncated
      const ourTemps = [...names].filter((name) => /^infradesk-[0-9a-f]{24}$/.test(name) && !names.has(`${name}.began`) && !keep.has(joinPath(folder, name)))
      if (root) return ourTemps.length ? (await sweep(root, folder, ourTemps)) && all : all
      for (const name of ourTemps) if (!(await removeTemp(session, joinPath(folder, name)))) all = false
      return all
    } catch (error) {
      // 없어진 폴더는 잊는다
      return error instanceof FileError && error.kind === 'not-found'
    }
  }

  /** root: 있으면 root가 만든 것만(session도 root의 것), 없으면 사용자가 만든 것만 지운다 */
  async function tidy(server: Server, session: Session, overwriting: Overwriting, root?: Hands): Promise<void> {
    const rooted = root !== undefined
    const each = async (paths: Map<string, Bound> | undefined, remove: (path: string) => Promise<boolean | 'running'>): Promise<void> => {
      for (const [path, bound] of [...(paths ?? [])]) {
        if (session.dead || Boolean(bound.admin) !== rooted || !sameBound(bound, boundTo(server))) continue
        const removed = await remove(path)
        if (removed === true) paths!.delete(path)
        else if (removed === false && !session.dead) stuck.add(stuckKey(server.id, path))
      }
    }
    // 파일 먼저, 그다음 빈 폴더
    await each(orphans.get(server.id), (path) => sweepOrphans(session, path, overwriting, root).then((all) => all || 'running'))
    await each(left.get(server.id), (path) => removeLeft(session, path, root))
    await each(spent.get(server.id), (path) => removeSpent(session, path, overwriting, root))
  }

  /**
   * 덮어쓰기의 임시 파일을 두는, 나만 들어가는 폴더. 올릴 맨 위 폴더 안에 만든다
   * (남이 쓸 수 있는 폴더에서도 그 안의 것은 바꿔치기할 수 없다. commands/files/common/replace.ts)
   */
  async function privateFolder(session: Session, server: Server, bound: Bound, root: string): Promise<string> {
    const path = tempName(root)
    note(using, server.id, path, bound)
    // 만든 직후에 강제로 꺼져도 다음에 알 수 있게
    await recorded()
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
    making,
    use,
    done,
    spend: (serverId: string, path: string, bound: Bound): void => note(spent, serverId, path, bound),
    tidy,
    privateFolder,
    /** 그 서버에 지금 치울 수 있는 것이 있다. 주소나 지문이 바뀐 것은 세지 않는다(그것 때문에 로그인하지 않는다). 지워지지 않던 것도 */
    leftOn(server: Server, rooted = false): boolean {
      const now = boundTo(server)
      return [left, spent, orphans].some((map) => [...(map.get(server.id) ?? [])].some(([path, bound]) => Boolean(bound.admin) === rooted && sameBound(bound, now) && !stuck.has(stuckKey(server.id, path))))
    },
    /** 적어 둘 것. 지운 서버의 것은 뺀다 */
    kept(): Pick<KeptTemps, 'left' | 'spent' | 'using'> {
      const entries = (map: Map<string, Map<string, Bound>>): KeptTemps['left'] => [...map].filter(([serverId, paths]) => paths.size && data.servers.get(serverId)).map(([serverId, paths]) => [serverId, [...paths]])
      return { left: [...entries(left), ...entries(creating)], spent: [...entries(spent), ...entries(using)], using: [...entries(using), ...entries(orphans)] }
    },
    /**
     * 주소나 지문이 바뀐 서버의 것은 여기서(앱을 켤 때) 잊는다. 켜 둔 동안에는 두어, 고친 것을 되돌리면 치운다.
     * 옛 주소의 파일은 앱이 더는 닿을 수 없다
     */
    restore(saved: Pick<KeptTemps, 'left' | 'spent' | 'using'>, referenced: Set<string>): void {
      keep = referenced
      const each = (list: KeptTemps['left'], put: (serverId: string, path: string, bound: Bound) => void): void => {
        for (const [serverId, paths] of list) {
          const server = data.servers.get(serverId)
          if (server) for (const [path, bound] of paths) if (sameBound(bound, boundTo(server))) put(serverId, path, bound)
        }
      }
      each(saved.using, (serverId, path, bound) => note(orphans, serverId, path, bound))
      // 이어 하는 줄이 쓰는 것은 그 줄의 것이다
      each(saved.left, (serverId, path, bound) => !referenced.has(path) && remember(serverId, path, bound))
      each(saved.spent, (serverId, path, bound) => note(spent, serverId, path, bound))
    }
  }
}

export type Temps = ReturnType<typeof createTemps>
