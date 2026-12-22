// 화면이 쓰는 유일한 입구. 나중에 IPC 구현으로 바꿔 끼운다
import type { InfraDeskApi } from '../../../shared/api'
import { createMockApi } from '../mocks'
import { applyScenario } from '../mocks/dev'

export const api: InfraDeskApi = createMockApi()

// 빌드한 앱에서는 이 줄과 mocks/dev가 통째로 빠진다
if (import.meta.env.DEV) window.dev?.onScenario(applyScenario)
