import type { InfraDeskApi } from '../../../shared/bridge/api'
import { delay, emitAll, ok, state } from './store'

export const data: InfraDeskApi['data'] = {
  async usage() {
    await delay()
    return {
      monitoringBytes: state.monitoringBytes,
      commandCount: state.commandCount,
      passwordCount: state.servers.filter((s) => s.auth.kind === 'password' && s.auth.saved).length,
      passphraseCount: state.keys.filter((k) => k.passphrase === 'keychain').length
    }
  },

  async clearMonitoring() {
    await delay()
    state.monitoringBytes = 0
    for (const detail of Object.values(state.details)) detail.history = []
    emitAll()
    return ok(undefined)
  },

  // 예시 데이터를 쓸 때도 그 데이터 폴더는 진짜로 있다
  openFolder: () => window.api.store.data.openFolder(),

  async clearSecrets() {
    await delay()
    state.servers = state.servers.map((s) =>
      s.auth.kind === 'password' ? { ...s, auth: { ...s.auth, saved: false } } : s
    )
    // 키 암호는 다음 접속 때 다시 묻고, 앱이 켜진 동안만 기억한다
    state.keys = state.keys.map((k) => (k.passphrase === 'keychain' ? { ...k, passphrase: 'session' } : k))
    emitAll()
    return ok(undefined)
  }
}
