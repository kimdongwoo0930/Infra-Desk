// InfraDeskApi의 가짜 구현. 이 폴더는 src/api/index.ts에서만 가져온다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { appInfo } from './appInfo'
import { check } from './check'
import { data } from './data'
import { files } from './files'
import { importFrom } from './importFrom'
import { keys } from './keys'
import { containers, monitoring, overview, startTicking } from './overview'
import { groups, servers } from './servers'
import { getSettings, settingsChannel, updateSettings } from './settings'
import { transfers } from './transfers'
import { delay, ok } from './store'
import { UPDATE_CHECK_MS } from './timing'

export function createMockApi(): InfraDeskApi {
  startTicking()
  return {
    // 예시 데이터는 켤 때마다 새로라 이어갈 화면이 없다
    screen: { restore: async () => ({ after: 'restart' as const, view: null, servers: {}, terminals: {}, suspect: [] }), save: async () => {}, opening: async () => {}, claimMarkNotice: async () => false },
    servers,
    groups,
    keys,
    check,
    importFrom,
    overview,
    monitoring,
    containers,
    files,
    transfers,
    data,
    settings: {
      async get() {
        await delay()
        return structuredClone(getSettings())
      },
      async update(patch) {
        await delay()
        return updateSettings(patch)
      },
      changed: (cb) => settingsChannel.subscribe(cb)
    },
    app: {
      async info() {
        await delay()
        return structuredClone(appInfo)
      },
      async checkUpdate() {
        await delay(UPDATE_CHECK_MS)
        appInfo.lastCheckedAt = Date.now()
        return ok({ isLatest: true, checkedAt: appInfo.lastCheckedAt })
      },
      // 예시는 파일이 없어서 알릴 문제도 없다
      problems: () => () => {}
    }
  }
}
