// `npm run dev:mock`: 예시 데이터. 빌드한 앱에는 들어가지 않는다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { ALL_FEATURES, type Features } from '../../../shared/config/features'
import { createMockApi } from '../mocks'
import { applyScenario } from '../mocks/dev'
import { mockLeftovers } from '../mocks/terminal/leftovers'
import { SentLog } from '../mocks/terminal/SentLog'
import { mockShell } from '../mocks/terminal/shell'
import type { TerminalSupport } from './terminal'

export const features: Features = ALL_FEATURES
export const api: InfraDeskApi = createMockApi()
const leftovers = mockLeftovers()
export const terminalSupport: TerminalSupport | null = { open: (serverId, from) => mockShell(serverId, from.key, leftovers, Boolean(from.container)), forget: () => {}, leftovers, Debug: SentLog }

window.dev?.onScenario(applyScenario)
