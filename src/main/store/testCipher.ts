// 시험용 암호화. 개발 때 INFRADESK_DATA_DIR을 정한 앱과 npm test만 쓴다.
// 사용자의 키체인에 항목을 만들지 않으려는 것이고, 열쇠가 코드에 있어서 비밀을 지키지 못한다
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { Cipher } from './secrets'

const KEY = createHash('sha256').update('infradesk test cipher').digest()

export const testCipher: Cipher = {
  kind: 'test',
  available: async () => true,
  async encrypt(text) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', KEY, iv)
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  },
  async decrypt(data) {
    const decipher = createDecipheriv('aes-256-gcm', KEY, data.subarray(0, 12))
    decipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  }
}
