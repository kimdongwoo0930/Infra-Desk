// InfraDeskApi의 가짜 구현. 이 폴더는 src/api/index.ts에서만 가져온다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { appInfo } from './appInfo'
import { check } from './check'
import { data } from './data'
import { files } from './files'
import { importFrom } from './importFrom'
import { keys } from './keys'
import { overview, startTicking } from './overview'
import { groups, servers } from './servers'
import { getSettings, settingsChannel, updateSettings } from './settings'
import { delay, ok } from './store'
import { UPDATE_CHECK_MS } from './timing'

export function createMockApi(): InfraDeskApi {
  startTicking()
  return {
    servers,
    groups,
    keys,
    check,
    importFrom,
    overview,
    files,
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
