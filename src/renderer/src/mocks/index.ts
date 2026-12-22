// InfraDeskApi의 가짜 구현. 이 폴더는 src/api/index.ts에서만 가져온다
import type { InfraDeskApi } from '../../../shared/api'
import { appInfo } from './appInfo'
import { check } from './check'
import { files } from './files'
import { importFrom } from './importFrom'
import { keys } from './keys'
import { overview, startTicking } from './overview'
import { groups, servers } from './servers'
import { getSettings, settingsChannel, updateSettings } from './settings'
import { delay } from './store'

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
      }
    }
  }
}
