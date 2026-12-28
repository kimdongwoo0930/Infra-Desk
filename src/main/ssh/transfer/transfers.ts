// 전송의 차림: 목록(queue.ts)에 방향마다의 훑기를 붙인다. Electron을 가져오지 않는다
import { lstat } from 'node:fs/promises'
import type { Result } from '../../../shared/models/result'
import type { DownloadLook } from '../../../shared/models/transfer'
import { fail } from '../../../shared/rules/serverRules'
import { createDownloads, type DownloadOptions } from './download'
import { createQueue, type QueueOptions } from './queue'
import { createUploads, type UploadOptions } from './upload'
import { transferRemoveTidyMs } from '../../config/transfer'

export interface TransfersOptions extends Omit<QueueOptions, 'tidy'>, Omit<DownloadOptions, 'data' | 'use'>, Omit<UploadOptions, 'data' | 'use' | 'useOpen'> {
  /** 시험에서 작은 값을 쓴다 */
  removeTidyMs?: number
}

export function createTransfers(options: TransfersOptions) {
  let uploads: ReturnType<typeof createUploads> | undefined
  const queue = createQueue({ ...options, tidy: (server, session) => uploads!.tidy(server, session) })
  const downloads = createDownloads({ ...options, use: queue.use })
  const up = (uploads = createUploads({ ...options, use: queue.use, useOpen: queue.useOpen }))
  const { revealPath, reveal, use, useOpen, closeAll, look, stopServerLines, ...rest } = queue

  return {
    ...rest,
    look: (serverId: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, downloads.prepare(paths)),
    /** paths는 main이 확인한 이 PC의 경로, folder는 서버의 폴더 */
    lookUpload: (serverId: string, folder: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, up.prepare(folder, paths)),
    /**
     * 서버를 목록에서 지우기 앞서 부른다. 지운 뒤에는 그 서버에 다시 갈 수 없어서, 전송을 멈추고 남긴 임시 파일과
     * 폴더를 지워 본다. 답이 없는 서버를 기다리지 않는다
     */
    async removing(serverId: string): Promise<void> {
      const tidied = async (): Promise<void> => {
        await stopServerLines(serverId)
        const server = options.data.servers.get(serverId)
        if (server && up.leftOn(serverId)) await useOpen(server, (session) => up.tidy(server, session))
      }
      let timer: NodeJS.Timeout | undefined
      await Promise.race([tidied().catch(() => {}), new Promise<void>((resolve) => (timer = setTimeout(resolve, options.removeTidyMs ?? transferRemoveTidyMs)))])
      clearTimeout(timer)
    },
    async reveal(id: number): Promise<Result<void>> {
      const path = revealPath(id)
      if (!path || !(await lstat(path).catch(() => undefined))) return fail('not-found', '받은 것을 찾을 수 없어요')
      reveal(path)
      return { ok: true, value: undefined }
    },
    /** 앱이 꺼진다. 받던 임시 파일은 바로 지운다 */
    closeAll(): void {
      up.closeAll()
      closeAll()
      downloads.closeAll()
    }
  }
}

export type Transfers = ReturnType<typeof createTransfers>
