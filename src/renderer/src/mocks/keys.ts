import type { InfraDeskApi } from '../../../shared/api'
import type { KeyInspection, SshKey } from '../../../shared/models'
import { delay, fail, listChannel, newId, ok, state } from './store'

// 다운로드 폴더에 있는 키는 AddKey 화면처럼 문제를 다 갖고 있다
function inspectPath(path: string): KeyInspection | null {
  if (!path.trim() || path === '~/.ssh/vps_rsa') return null
  const risky = path.startsWith('~/Downloads/')
  return {
    path,
    type: risky ? 'RSA 4096' : 'ED25519',
    fingerprint: risky ? 'SHA256:9fQ2…kX0w' : 'SHA256:b6Yt1KdE…s8Hn',
    mode: risky ? '644' : '600',
    tooOpen: risky,
    encrypted: risky,
    inDownloads: risky
  }
}

export const keys: InfraDeskApi['keys'] = {
  async list() {
    await delay()
    return structuredClone(state.keys)
  },

  async inspect(path) {
    await delay()
    const result = inspectPath(path)
    return result ? ok(result) : fail('not-found', '키 파일이 없어요')
  },

  async add(input) {
    await delay()
    const found = inspectPath(input.path)
    const name = input.name.trim()
    if (!found) return fail('not-found', '키 파일이 없어요')
    if (!name) return fail('invalid-name', '이름을 넣어주세요')
    if (state.keys.some((k) => k.name === name)) return fail('duplicate-name', '같은 이름의 키가 있어요')
    if (found.encrypted && !input.passphrase) return fail('passphrase-required', '키 암호를 넣어주세요')
    // 키 암호는 저장하지도 기록하지도 않는다. 저장 여부만 남긴다
    const key: SshKey = {
      id: newId('key'),
      name,
      path: input.moveToSsh ? `~/.ssh/${input.path.split('/').at(-1)}` : input.path,
      type: found.type,
      fingerprint: found.fingerprint,
      passphrase: !found.encrypted ? 'none' : input.savePassphrase ? 'keychain' : 'session'
    }
    state.keys.push(key)
    listChannel.emit()
    return ok(structuredClone(key))
  }
}
