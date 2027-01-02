import { reattachScript } from '../../commands/containers/common/detach'
import { pullScript } from '../../commands/containers/common/pull'
import { containerChangeScript, readChange } from '../../commands/containers/common/change'
import { composeFilesScript, composeHashScript, composeInspectScript, composeNameScript, composeUpScript } from '../../commands/containers/common/compose'
import { containerEnvScript } from '../../commands/containers/common/env'
import { createScript, readCreated, readLook, runLookScript } from '../../commands/containers/common/create'
import { imageListScript } from '../../commands/containers/common/images'
import { composeImageLabelsScript } from '../../commands/containers/common/compose'
import { readImageLabels } from '../composePlan'
import { revivalScript } from '../../commands/containers/common/revival'
import { containerLogScript } from '../../commands/containers/common/logs'
import { containerListScript, containerStatsScript } from '../../commands/containers/common/list'
import { dockerProbeScript } from '../../commands/containers/common/probe'
import { containerPipeScript } from '../../commands/containers/common/session'
import type { ContainerTool } from '../tool'
import { readEnv } from './env'
import { readImages } from './images'
import { readRevival } from './revival'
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
  composeInspect: composeInspectScript,
  composeFiles: composeFilesScript,
  composeHash: composeHashScript,
  composeUp: composeUpScript,
  pull: pullScript,
  reattach: reattachScript,
  composeName: composeNameScript,
  images: imageListScript,
  readImages,
  imageLabels: composeImageLabelsScript,
  readImageLabels,
  revival: revivalScript,
  readRevival,
  runLook: runLookScript,
  readLook,
  create: createScript,
  readCreated,
  readChange,
  readEnv,
  readProbe,
  readList,
  readStats
}
