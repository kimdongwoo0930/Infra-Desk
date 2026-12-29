// 업로드: 이 PC에서 훑고, 서버의 폴더와 견주고, 임시 파일로 올려 이름을 주거나 덮어쓴다
import { folderMaxEntries } from '../../../config/serverFiles'
import { replaceBaseMs, replaceBatchMax, replaceBatchMaxPathBytes, replaceMinBytesPerSecond, replaceWaitMaxMs, replaceWaitPollMs, resumeMinBytes, resumeTailBytes, transferChunkBytes, transferFolderParallel, transferMaxDepth, transferMaxEntries, transferUploadParallel } from '../../../config/transfer'
import type { Server } from '../../../../shared/models/server'
import type { Recorder } from '../../../log/record'
import type { VerifiedConnection } from '../../connection/client'
import type { Session } from '../../files/session'
import type { DataService } from '../../../store/dataService'
import type { Admin } from '../../admin/admin'
import type { ScanLimits } from '../download/scan'
import { userHands, type Hands } from '../hands'
import type { Queue, Work } from '../queue'
import { createReplacer, type Editing } from './overwrite'
import type { KeptTemps, UploadPlan } from './plan'
import { createPrepare } from './prepare'
import { createRecheck } from './recheck'
import { freeOn } from './remote'
import { createTemps } from './temps'
import { createUploadWork } from './work'

export type { UploadPlan } from './plan'

export interface UploadOptions {
  data: DataService
  use: Queue['use']
  /** 덮어쓰기와 치우기. 새로 로그인하지 않는다 */
  useOpen: Queue['useOpen']
  log: Recorder
  admin?: Admin
  /** 적어 둘 것이 디스크에 남을 때까지 */
  recorded?: () => Promise<void>
  /** 편집기가 같은 파일을 저장하는 중인지 */
  editing?: Editing
  /** 아래는 시험에서 작은 값을 쓴다 */
  chunk?: number
  uploadParallel?: number
  scanLimits?: Partial<ScanLimits>
  listEntries?: number
  replaceMax?: number
  replaceWait?: { pollMs: number; maxMs: number }
  /** 서버의 남은 자리 */
  serverFree?: typeof freeOn
  resumeMin?: number
  resumeTail?: number
}

export function createUploads({ data, use, useOpen, log, chunk = transferChunkBytes, uploadParallel = transferUploadParallel, scanLimits, listEntries = folderMaxEntries, replaceMax = replaceBatchMax, replaceWait = { pollMs: replaceWaitPollMs, maxMs: replaceWaitMaxMs }, serverFree = freeOn, resumeMin = resumeMinBytes, resumeTail = resumeTailBytes, recorded = () => Promise.resolve(), admin, editing }: UploadOptions) {
  const limits: ScanLimits = { entries: transferMaxEntries, depth: transferMaxDepth, parallel: transferFolderParallel, ...scanLimits }
  const temps = createTemps(data, recorded)
  const { leftOn } = temps
  const tidy = (server: Server, session: Session, connection: VerifiedConnection, root?: Hands): Promise<void> =>
    temps.tidy(server, root?.session ?? session, replacer.overwriting(server, root ?? userHands(server, session, connection, log)), root)

  const replacer = createReplacer({
    recorded,
    editing,
    use: useOpen,
    data,
    log,
    drop: (item) => temps.remember(item.server.id, item.temp, item.bound),
    tidy,
    maxPairs: replaceMax,
    wait: replaceWait,
    maxPathBytes: replaceBatchMaxPathBytes,
    timeoutMs: (bytes) => replaceBaseMs + Math.ceil((bytes / replaceMinBytesPerSecond) * 1000)
  })

  const recheck = createRecheck({ resumeMin, resumeTail, temps })
  const work = createUploadWork({ useOpen, limits, chunk, uploadParallel, resumeMin, serverFree, replacer, temps, recheck, tidy })
  const prepare = createPrepare({ use, limits, listEntries, serverFree, temps, work, admin })

  return {
    prepare,
    restore: (plan: UploadPlan, paths: (string | null)[], elevated: boolean): Work => work(plan.bound, plan.root, plan.folder, plan.item, elevated, paths),
    /** 적어 둘 것. 지운 서버의 것은 뺀다 */
    kept(): KeptTemps {
      return { ...temps.kept(), unsure: replacer.unsure().filter(([serverId]) => data.servers.get(serverId)) }
    },
    /** referenced: 되살리는 줄이 적어 둔 임시 파일 */
    restoreKept(saved: KeptTemps, referenced: Set<string>): void {
      temps.restore(saved, referenced)
      replacer.restore(saved.unsure)
    },
    tidy,
    leftOn,
    replacer,
    closeAll: replacer.closeAll
  }
}
