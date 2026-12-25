import type { InfraDeskApi } from '../../../shared/bridge/api'
import { type KeyInspection, type SshKey } from '../../../shared/models'
import { MISSING_KEY, WRONG_PASSPHRASE } from './rules'
import { sameName } from '../../../shared/rules/serverRules'
import { delay, fail, listChannel, newId, ok, state } from './store'
import { nameMaxChars } from '../../../shared/config/limits'

// 다운로드 폴더에 있는 키는 AddKey 화면처럼 문제를 다 갖고 있다
function inspectPath(path: string): KeyInspection | null {
  if (!/^(~\/|\/)[^\s]*[^/\s]$/.test(path) || path === MISSING_KEY) return null
  const risky = path.startsWith('~/Downloads/')
  return {
    path,
    format: 'openssh',
    link: false,
    type: risky ? 'RSA 4096' : 'ED25519',
    fingerprint: risky ? 'SHA256:9fQ2…kX0w' : 'SHA256:b6Yt1KdE…s8Hn',
    mode: risky ? '644' : '600',
    tooOpen: risky,
    encrypted: risky,
    inDownloads: risky
  }
}

const fileName = (path: string): string => path.split('/').at(-1) ?? path

/** 같은 이름이 있으면 뒤에 번호를 붙인다 */
function freeName(base: string): string {
  const short = base.slice(0, nameMaxChars - 4)
  let name = short
  for (let n = 2; state.keys.some((k) => sameName(k.name, name)); n++) name = `${short}-${n}`
  return name
}

/** 가져온 서버의 키 경로를 키 목록의 키로 바꾼다. 없으면 넣는다 */
export function keyIdForPath(path: string): string {
  const found = state.keys.find((k) => k.path === path)
  if (found) return found.id
  const inspected = inspectPath(path)
  const key: SshKey = {
    id: newId('key'),
    name: freeName(fileName(path)),
    path,
    type: inspected?.type ?? 'ED25519',
    fingerprint: inspected?.fingerprint ?? '',
    passphrase: 'none'
  }
  state.keys.push(key)
  return key.id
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

  async cancelAdd() {},

  async add(input) {
    await delay()
    const found = inspectPath(input.path)
    const name = input.name.trim()
    if (!found) return fail('not-found', '키 파일이 없어요')
    const path = input.moveToSsh ? `~/.ssh/${fileName(input.path)}` : input.path
    if (state.keys.some((k) => k.path === path || k.path === input.path)) {
      return fail('duplicate-path', '이미 추가한 키 파일이에요')
    }
    if (!name) return fail('invalid-name', '이름을 넣어주세요')
    if (name.length > nameMaxChars) return fail('invalid-name', `이름은 ${nameMaxChars}자까지예요`)
    if (state.keys.some((k) => sameName(k.name, name))) return fail('duplicate-name', '같은 이름의 키가 있어요')
    if (found.encrypted && !input.passphrase) return fail('passphrase-required', '키 암호를 넣어주세요')
    if (found.encrypted && input.passphrase === WRONG_PASSPHRASE) {
      return fail('wrong-passphrase', '키 암호가 맞지 않아요')
    }
    // 키 암호는 저장하지도 기록하지도 않는다. 저장 여부만 남긴다
    const key: SshKey = {
      id: newId('key'),
      name,
      path,
      type: found.type,
      fingerprint: found.fingerprint,
      passphrase: !found.encrypted ? 'none' : input.savePassphrase ? 'keychain' : 'session'
    }
    state.keys.push(key)
    listChannel.emit()
    return ok(structuredClone(key))
  },

  async rename(keyId, given) {
    await delay()
    const key = state.keys.find((k) => k.id === keyId)
    const name = given.trim()
    if (!key) return fail('not-found', '키가 없어요')
    if (!name) return fail('invalid-name', '이름을 넣어주세요')
    if (name.length > nameMaxChars) return fail('invalid-name', `이름은 ${nameMaxChars}자까지예요`)
    if (state.keys.some((k) => k !== key && sameName(k.name, name))) return fail('duplicate-name', '같은 이름의 키가 있어요')
    key.name = name
    listChannel.emit()
    return ok(structuredClone(key))
  },

  async remove(keyId) {
    await delay()
    const servers = state.servers.filter((s) => s.auth.kind === 'key' && s.auth.keyId === keyId).map((s) => s.name)
    if (servers.length > 0) return { ok: false, code: 'key-in-use', message: '이 키를 쓰는 서버가 있어요', servers }
    state.keys = state.keys.filter((k) => k.id !== keyId)
    listChannel.emit()
    return ok(undefined)
  },

  async pickFile() {
    await delay()
    return '~/Downloads/oci-db-new.key'
  }
}
