// `npm run dev:mock`: 예시 데이터. 빌드한 앱에는 들어가지 않는다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { ALL_FEATURES, type Features } from '../../../shared/config/features'
import { createMockApi } from '../mocks'
import { applyScenario } from '../mocks/dev'

export const features: Features = ALL_FEATURES
export const api: InfraDeskApi = createMockApi()

window.dev?.onScenario(applyScenario)
