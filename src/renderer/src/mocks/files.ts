import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { FileEntry, OpenedFile } from '../../../shared/models'
import { joinPath, normalizePath } from '../../../shared/rules/path'
import { delay, fail, ok, state } from './store'
import { DAY } from './timing'

// 이름이 /로 끝나면 폴더. 이름>dir, 이름>file, 이름>broken은 링크
const trees: Record<string, Record<string, string[]>> = {
  'discord-bot': {
    '/home/ubuntu': ['app/', 'backups/', 'private/', 'many/', 'current>dir', 'notes>file', 'old-logs>broken', '.env', 'README.md'],
    '/home/ubuntu/app': ['logs/', 'bot.py', 'config.py', 'docker-compose.yml', 'logo.png', 'secret.key'],
    '/home/ubuntu/app/logs': ['bot.log', 'error.log'],
    '/home/ubuntu/current': ['logs/', 'bot.py'],
    '/home/ubuntu/backups': ['redis-dump.rdb'],
    '/home/ubuntu/many': Array.from({ length: 5000 }, (_, i) => `log-${String(i).padStart(4, '0')}.txt`)
  },
  'oci-db': {
    '/home/ubuntu': ['.ssh/', 'backups/', '.bashrc', '.profile'],
    '/home/ubuntu/.ssh': ['authorized_keys'],
    '/home/ubuntu/backups': ['postgres/'],
    '/home/ubuntu/backups/postgres': []
  },
  'mac-mini': {
    '/Users/dongwoo': ['Documents/', 'Downloads/', '.zshrc'],
    '/Users/dongwoo/Documents': [],
    '/Users/dongwoo/Downloads': []
  }
}

/** 있지만 권한이 없는 폴더 */
const denied = new Set(['/home/ubuntu/private', '/root'])

/** 새로 추가한 서버는 로그인 폴더에 기본 파일만 있다 */
function homeOf(serverId: string): string {
  const user = state.servers.find((s) => s.id === serverId)?.user ?? 'ubuntu'
  if (serverId === 'mac-mini') return `/Users/${user}`
  return user === 'root' ? '/root' : `/home/${user}`
}

function entryOf(folder: string, raw: string): FileEntry {
  const [text = raw, target] = raw.split('>')
  const dir = text.endsWith('/')
  const name = dir ? text.slice(0, -1) : text
  return {
    name,
    path: joinPath(folder, name),
    kind: target ? 'link' : dir ? 'dir' : 'file',
    ...(target && { linkTo: target as FileEntry['linkTo'] }),
    size: dir ? 4096 : 200 + name.length * 137,
    modifiedAt: Date.now() - name.length * DAY,
    mode: dir ? 0o040755 : target ? 0o120777 : 0o100644,
    uid: 1000,
    gid: 1000
  }
}

const COMPOSE = `services:
  discord-bot:
    build: .
    restart: unless-stopped
    env_file: .env
    depends_on:
      - redis
  nginx:
    image: nginx:1.27-alpine
    ports:
      - "80:80"   # 웹
      - "443:443"
  redis:
    image: redis:7-alpine
`

const logLines = (day: string, count: number): string =>
  Array.from({ length: count }, (_, i) => `${day} 09:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')} INFO  boot: shard ${i % 4} ready\n`).join('')

const opened = (size: number, content: OpenedFile['content']): OpenedFile => ({ ticket: 1, size, mode: 0o100644, uid: 1000, bom: false, eol: 'lf', content })

/** 예시 내용: 큰 로그, 글자가 아닌 파일, 권한 없는 파일, 그 밖의 것 */
function contentOf(path: string): OpenedFile | [code: string, message: string] {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (name === 'bot.log') return opened(48.2 * 1024 * 1024, { kind: 'ends', head: logLines('2026-11-12', 80), tail: logLines('2026-11-26', 80), skipped: 46.2 * 1024 * 1024 })
  if (name === 'logo.png' || name.endsWith('.rdb')) return ['not-text', '글자 파일이 아니라서 열 수 없어요']
  if (name === 'secret.key') return ['permission', '권한이 없어서 열 수 없어요']
  const text = name.endsWith('.yml') ? COMPOSE : `# ${name}\n# 예시 파일이에요\n`
  return opened(new TextEncoder().encode(text).length, { kind: 'whole', text })
}

export const files: InfraDeskApi['files'] = {
  async read(serverId, path) {
    await delay()
    if (state.statuses[serverId]?.kind !== 'connected') return fail('failed', '파일을 읽지 못했어요')
    const content = contentOf(path)
    return Array.isArray(content) ? fail(...content) : ok(content)
  },

  async save() {
    return { ok: false, code: 'failed', message: '예시 데이터는 저장하지 않아요' }
  },
  async settle() {
    return null
  },
  async check() {
    return null
  },
  async progress() {
    return null
  },
  async drop() {},
  // 예시 데이터의 파일은 바꾸지 않는다
  async create() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async rename() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async removeLook() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async removeCount() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async removeDrop() {},
  async remove() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async pasteLook() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async paste() {
    return fail('failed', '예시 데이터는 바꾸지 않아요')
  },
  async pasteCancel() {},
  async sudoAsks() {
    return ok({ password: false, confirmed: false })
  },
  async unlockCancel() {},
  async unlock() {
    return fail('sudo-unusable', '예시 데이터는 관리자 권한을 쓰지 않아요')
  },

  async home(serverId) {
    await delay()
    if (state.statuses[serverId]?.kind !== 'connected') return fail('failed', '폴더를 읽지 못했어요')
    return ok(homeOf(serverId))
  },

  async list(serverId, input) {
    await delay()
    if (state.statuses[serverId]?.kind !== 'connected') return fail('failed', '폴더를 읽지 못했어요')
    const path = normalizePath(input)
    if (denied.has(path)) return fail('permission', '권한이 없어서 볼 수 없어요')
    const names = (trees[serverId] ?? { [homeOf(serverId)]: ['.bashrc', '.profile'] })[path]
    if (!names) return fail('not-found', '없는 폴더예요')
    return ok({ path, entries: names.map((raw) => entryOf(path, raw)), truncated: false })
  }
}
