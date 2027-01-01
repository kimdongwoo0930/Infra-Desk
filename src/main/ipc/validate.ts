// 화면에서 온 값은 믿지 않는다. 모양이 맞는 것만 새 객체로 만든다. 모르는 필드는 버린다
import type { KeyInput } from '../../shared/models/keys'
import type { DraftAuth, ServerDraft } from '../../shared/models/server'
import { isRecord } from '../store/jsonDoc'
import { idMaxChars, secretMaxChars, textMaxChars } from '../../shared/config/limits'

const own = (object: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(object, key) ? object[key] : undefined

export const isText = (value: unknown, max = textMaxChars): value is string =>
  typeof value === 'string' && value.length <= max

export const isId = (value: unknown): value is string => isText(value, idMaxChars) && value.length > 0

function parseAuth(value: unknown): DraftAuth | null {
  if (!isRecord(value)) return null
  switch (own(value, 'kind')) {
    case 'key': {
      const keyId = own(value, 'keyId')
      return isText(keyId) ? { kind: 'key', keyId } : null
    }
    case 'key-path': {
      const path = own(value, 'path')
      return isText(path) ? { kind: 'key-path', path } : null
    }
    case 'agent': {
      const identityAgent = own(value, 'identityAgent')
      const publicKey = own(value, 'publicKey')
      // 틀린 값을 빼고 받으면 "키 하나만"이 "agent의 모든 키"가 된다
      const wrong = (path: unknown): boolean => path !== undefined && !(isText(path) && path)
      if (wrong(identityAgent) || wrong(publicKey)) return null
      return {
        kind: 'agent',
        ...(identityAgent !== undefined && { identityAgent: identityAgent as string }),
        ...(publicKey !== undefined && { publicKey: publicKey as string })
      }
    }
    case 'password':
      return { kind: 'password', saved: false }
    case 'tailscale-ssh':
      return { kind: 'tailscale-ssh' }
    default:
      return null
  }
}

export function parseDraft(value: unknown): ServerDraft | null {
  if (!isRecord(value)) return null
  const name = own(value, 'name')
  const groupId = own(value, 'groupId')
  const host = own(value, 'host')
  const port = own(value, 'port')
  const user = own(value, 'user')
  const source = own(value, 'source')
  const password = own(value, 'password')
  const auth = parseAuth(own(value, 'auth'))
  if (!isText(name) || !isText(groupId) || !isText(host) || !isText(user) || typeof port !== 'number' || !auth) {
    return null
  }
  if (source !== 'manual' && source !== 'ssh-config' && source !== 'tailscale') return null
  if (password !== undefined && !isText(password, secretMaxChars)) return null
  const draft: ServerDraft = { name, groupId, host, port, user, auth, source }
  if (password !== undefined) draft.password = password
  return draft
}

export function parseKeyInput(value: unknown): KeyInput | null {
  if (!isRecord(value)) return null
  const path = own(value, 'path')
  const name = own(value, 'name')
  const passphrase = own(value, 'passphrase')
  const savePassphrase = own(value, 'savePassphrase')
  const fixMode = own(value, 'fixMode')
  const moveToSsh = own(value, 'moveToSsh')
  if (!isText(path) || !isText(name)) return null
  if (passphrase !== undefined && !isText(passphrase, secretMaxChars)) return null
  if (typeof savePassphrase !== 'boolean' || typeof fixMode !== 'boolean' || typeof moveToSsh !== 'boolean') return null
  const input: KeyInput = { path, name, savePassphrase, fixMode, moveToSsh }
  if (passphrase !== undefined) input.passphrase = passphrase
  return input
}

/** 컨테이너 번호: 16진수 64자 */
export const isContainerId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)
