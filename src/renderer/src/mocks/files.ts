import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { FileEntry } from '../../../shared/models'
import { delay, fail, ok, state } from './store'
import { DAY } from './timing'

// 이름이 /로 끝나면 폴더
const trees: Record<string, Record<string, string[]>> = {
  'discord-bot': {
    '/home/ubuntu': ['app/', 'backups/', '.env', 'README.md'],
    '/home/ubuntu/app': ['logs/', 'bot.py', 'config.py', 'docker-compose.yml'],
    '/home/ubuntu/app/logs': ['bot.log', 'error.log'],
    '/home/ubuntu/backups': ['redis-dump.rdb']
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

/** 새로 추가한 서버는 로그인 폴더에 기본 파일만 있다 */
function homeOf(serverId: string): string {
  const user = state.servers.find((s) => s.id === serverId)?.user ?? 'ubuntu'
  if (serverId === 'mac-mini') return `/Users/${user}`
  return user === 'root' ? '/root' : `/home/${user}`
}

export const files: InfraDeskApi['files'] = {
  async home(serverId) {
    await delay()
    if (state.statuses[serverId]?.kind !== 'connected') return fail('not-connected', '파일을 볼 수 없어요')
    return ok(homeOf(serverId))
  },

  async list(serverId, path) {
    await delay()
    if (state.statuses[serverId]?.kind !== 'connected') return fail('not-connected', '파일을 볼 수 없어요')
    const names = (trees[serverId] ?? { [homeOf(serverId)]: ['.bashrc', '.profile'] })[path]
    if (!names) return fail('not-found', '없는 폴더예요')
    const entries = names.map((raw): FileEntry => {
      const dir = raw.endsWith('/')
      const name = dir ? raw.slice(0, -1) : raw
      return {
        name,
        path: `${path}/${name}`,
        kind: dir ? 'dir' : 'file',
        size: dir ? 4096 : 200 + name.length * 137,
        modifiedAt: Date.now() - name.length * DAY
      }
    })
    return ok(entries)
  }
}
