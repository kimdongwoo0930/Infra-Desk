// 파일 이름으로 고르는 "자주 쓰는 이름". 들여쓴 깊이는 보지 않는다
import { languageOf } from '../../describe'
import { COMPOSE } from './compose'
import { DOCKERFILE } from './dockerfile'
import { NGINX } from './nginx'
import { SYSTEMD } from './systemd'

export function commonWords(path: string): readonly string[] {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase().replace(/(?<=.)(\.(bak|old|orig))+$/, '')
  if (/^(docker-)?compose.*\.ya?ml$/.test(name)) return COMPOSE
  if (/\.(service|timer|socket|mount)$/.test(name)) return SYSTEMD
  const language = languageOf(path)
  if (language === 'dockerfile') return DOCKERFILE
  if (language === 'nginx') return NGINX
  return []
}
