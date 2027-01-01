import { containerChangeScript, readChange } from '../../commands/containers/common/change'
import { containerEnvScript } from '../../commands/containers/common/env'
import { containerLogScript } from '../../commands/containers/common/logs'
import { containerListScript, containerStatsScript } from '../../commands/containers/common/list'
import { dockerProbeScript } from '../../commands/containers/common/probe'
import { containerPipeScript } from '../../commands/containers/common/session'
import type { ContainerTool } from '../tool'
import { readEnv } from './env'
import { readList } from './list'
import { readProbe } from './probe'
import { readStats } from './stats'

export const docker: ContainerTool = {
  probe: dockerProbeScript,
  list: containerListScript,
  stats: containerStatsScript,
  pipe: containerPipeScript,
  logs: containerLogScript,
  env: containerEnvScript,
  change: containerChangeScript,
  readChange,
  readEnv,
  readProbe,
  readList,
  readStats
}
