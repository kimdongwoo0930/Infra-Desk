// keys.json: 키 목록. 파일 경로만 있고 내용은 없다
import { join } from 'node:path'
import type { SshKey } from '../../shared/models/keys'
import { JsonDoc, type Raw, type WriteText } from './jsonDoc'
import { list, text } from './parse'

export interface KeyData {
  keys: SshKey[]
}

function parseKey(raw: Raw): SshKey | null {
  const id = text(raw['id'])
  const name = text(raw['name'])
  const path = text(raw['path'])
  const type = text(raw['type'])
  const { fingerprint, passphrase } = raw
  if (!id || !name || !path || !type || typeof fingerprint !== 'string') return null
  if (passphrase !== 'none' && passphrase !== 'session' && passphrase !== 'keychain') return null
  return { id, name, path, type, fingerprint, passphrase }
}

export const keyDoc = (dir: string, write?: WriteText): JsonDoc<KeyData> =>
  new JsonDoc<KeyData>({
    path: join(dir, 'keys.json'),
    version: 1,
    parse: (raw) => {
      const keys = list(raw['keys'], parseKey)
      return keys && { keys }
    },
    serialize: (data) => data,
    fallback: () => ({ keys: [] }),
    write
  })
