// OS 키체인(safeStorage)으로 암호화. 처음 쓸 때까지는 키체인을 건드리지 않는다
import { safeStorage } from 'electron'
import { platform } from './system/platform'
import type { Cipher } from './store/secrets'

export const safeStorageCipher: Cipher = {
  kind: 'safeStorage',
  async available() {
    // 리눅스에서 열쇠 보관함이 없으면 사실상 평문이라 쓰지 않는다
    if (platform().os === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false
    return safeStorage.isAsyncEncryptionAvailable()
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result
}
