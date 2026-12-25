// 읽은 목록을 화면에 넘길 모양으로. 보이기만 하는 글은 안 보이는 문자를 빼고 자른다.
// 인증의 경로는 확인과 저장에 되돌려 받아 그대로 쓰는 값이라 바꾸지 않는다. 화면이 보일 때 뺀다
import type { SshConfigList } from '../../../shared/models/importFrom'
import { shown } from '../../../shared/rules/text'
import { aliasMaxChars } from '../../config/importFrom'

export const forScreen = ({ hosts, skippedMatches, unread, ...rest }: SshConfigList): SshConfigList => ({
  ...rest,
  // 안 보이는 문자가 든 이름·사용자·주소는 choose.ts가 이미 추가할 수 없게 했다
  hosts: hosts.map((host) => ({ ...host, alias: shown(host.alias, aliasMaxChars), host: shown(host.host), user: shown(host.user) })),
  skippedMatches: skippedMatches.map((name) => shown(name, 32)),
  unread: unread.map((file) => ({ ...file, path: shown(file.path) }))
})
