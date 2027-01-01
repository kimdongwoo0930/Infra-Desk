import { containerListScript, containerStatsScript } from '../../commands/containers/common/list'
import { dockerProbeScript } from '../../commands/containers/common/probe'
import type { ContainerTool } from '../tool'
import { readList } from './list'
import { readProbe } from './probe'
import { readStats } from './stats'

export const docker: ContainerTool = {
  probe: dockerProbeScript,
  list: containerListScript,
  stats: containerStatsScript,
  readProbe,
  readList,
  readStats
}
