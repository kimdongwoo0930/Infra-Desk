// 설정 파일을 안전하게 읽고 Include의 무늬를 편다. 내용은 기록하지 않는다
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, statSync, type Stats } from 'node:fs'
import { errorCode } from '../../store/jsonDoc'
import { platform } from '../../system/platform'
import { configFileMaxBytes, configFilesMax, configTotalMaxBytes, globPatternMaxChars, unreadCountedMax, unreadListMax } from '../../config/importFrom'
import { parseConfig, type Line } from './lines'
import { matchName } from './match'
import type { Clock } from './clock'
import type { FileProblem, UnreadFile } from '../../../shared/models/importFrom'

export const PROBLEM_TEXT: Record<FileProblem, string> = {
  denied: '파일을 읽을 권한이 없어요',
  unsafe: '다른 사용자가 고칠 수 있는 파일이라 읽지 않았어요',
  'not-file': '파일이 아니라서 읽지 않았어요',
  'too-large': '파일이 너무 커서 읽지 않았어요',
  unreadable: '파일을 읽지 못했어요',
  network: '네트워크 경로라 읽지 않았어요'
}

/** ~/.ssh/config 자체를 못 읽었을 때. 뒤에 오는 말에 맞춰 조사를 붙인다 */
export const rootProblemText = (problem: FileProblem): string =>
  `~/.ssh/config${problem === 'unsafe' ? '는' : problem === 'not-file' ? '가' : ''} ${PROBLEM_TEXT[problem]}`

export type Loaded = Line[] | FileProblem | 'missing'

/** OpenSSH처럼: 주인이 나나 root이고 그룹과 모두가 쓸 수 없어야 한다. Windows는 보지 않는다 */
const safe = (stats: Stats, uid: number | undefined): boolean =>
  !platform().hasFileModes || uid === undefined || ((stats.uid === 0 || stats.uid === uid) && (stats.mode & 0o022) === 0)

const problemOf = (error: unknown): FileProblem | 'missing' => {
  const code = errorCode(error)
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
  return code === 'EACCES' || code === 'EPERM' ? 'denied' : 'unreadable'
}

/** 같은 파일은 한 번만 읽는다. 읽지 못한 Include는 unread에 남는다 */
export function fileReader(uid: number | undefined) {
  const cache = new Map<string, Loaded>()
  const unread: UnreadFile[] = []
  let count = 0
  let total = 0
  let dropped = 0
  let more = 0
  const note = (path: string, reason: FileProblem): void => {
    if (unread.length < unreadListMax) unread.push({ path, reason, message: PROBLEM_TEXT[reason] })
    else more++
  }

  function read(path: string): Loaded {
    let fd: number | undefined
    try {
      // 링크는 따라간다. FIFO는 여는 것부터 멈추니 먼저 종류를 본다
      if (!statSync(path).isFile()) return 'not-file'
      fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
      const stats = fstatSync(fd)
      if (!stats.isFile()) return 'not-file'
      if (!safe(stats, uid)) return 'unsafe'
      if (stats.size > configFileMaxBytes || count >= configFilesMax) return 'too-large'
      // 크기를 믿지 않고 상한보다 한 바이트 더 읽어 본다
      const buffer = Buffer.alloc(Math.min(configFileMaxBytes, configTotalMaxBytes - total) + 1)
      let length = 0
      for (let got = -1; got !== 0 && length < buffer.length; length += got) got = readSync(fd, buffer, length, buffer.length - length, null)
      if (length === buffer.length) return 'too-large'
      count++
      total += length
      const parsed = parseConfig(buffer.toString('utf8', 0, length))
      dropped += parsed.dropped
      return parsed.lines
    } catch (error) {
      return problemOf(error)
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  return {
    unread,
    /** 목록에 담지 않은 읽지 못한 파일의 수 */
    unreadMore: (): number => more,
    /** 읽은 파일들에서 쓰지 못한 줄의 수 */
    dropped: (): number => dropped,
    /** 열어 보지도 않는 Include. 같은 것은 한 번만 남긴다 */
    block(path: string): void {
      // 다 센 뒤에는 기억하지 않는다. 네트워크 경로는 파일 수의 상한이 없다
      if (cache.has(path) || more >= unreadCountedMax) return
      cache.set(path, 'network')
      note(path, 'network')
    },
    load(path: string): Loaded {
      let found = cache.get(path)
      if (found === undefined) {
        found = read(path)
        cache.set(path, found)
        // 없는 파일은 OpenSSH처럼 조용히 넘어간다
        if (typeof found === 'string' && found !== 'missing') note(path, found)
      }
      return found
    }
  }
}

const hasWildcard = (part: string): boolean => /[*?[]/.test(part)

/** 절대 경로의 무늬에 맞는 경로. glob(3)처럼 이름순이고 `*`는 점으로 시작하는 이름을 빼놓는다. 무늬가 없으면 그대로 */
export function globPaths(pattern: string, clock?: Clock): string[] {
  const { path } = platform()
  if (!hasWildcard(pattern)) return [pattern]
  const root = path.parse(pattern).root
  let found = [root]
  for (const part of pattern.slice(root.length).split(path.sep).filter(Boolean)) {
    // 파일 이름은 255자까지다. 그보다 훨씬 긴 무늬는 맞춰 보지 않는다
    if (part.length > globPatternMaxChars) return []
    if (!hasWildcard(part)) {
      found = found.map((dir) => path.join(dir, part))
      continue
    }
    const next: string[] = []
    for (const dir of found) {
      clock?.check()
      try {
        const names = readdirSync(dir).filter((name) => (part.startsWith('.') || !name.startsWith('.')) && matchName(name, part))
        for (const name of names.sort()) next.push(path.join(dir, name))
      } catch {
        // 폴더가 아니거나 읽지 못하면 넘어간다
      }
      // 더 펼쳐도 읽지 않는다
      if (next.length > configFilesMax) break
    }
    found = next.slice(0, configFilesMax + 1)
  }
  return found
}
