// 전송의 차림: 목록(queue.ts)에 방향마다의 훑기를 붙인다. Electron을 가져오지 않는다
import { lstat } from 'node:fs/promises'
import type { Result } from '../../../shared/models/result'
import type { DownloadLook } from '../../../shared/models/transfer'
import { fail } from '../../../shared/rules/serverRules'
import { createDownloads, type DownloadOptions } from './download'
import { createQueue, type QueueOptions } from './queue'
import { createUploads, type UploadOptions } from './upload'

export interface TransfersOptions extends Omit<QueueOptions, 'tidy'>, Omit<DownloadOptions, 'data' | 'use'>, Omit<UploadOptions, 'data' | 'use'> {}

export function createTransfers(options: TransfersOptions) {
  let uploads: ReturnType<typeof createUploads> | undefined
  const queue = createQueue({ ...options, tidy: (server, session) => uploads!.tidy(server, session) })
  const downloads = createDownloads({ ...options, use: queue.use })
  const up = (uploads = createUploads({ ...options, use: queue.use }))
  const { revealPath, reveal, use: _use, closeAll, look, ...rest } = queue

  return {
    ...rest,
    look: (serverId: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, downloads.prepare(paths)),
    /** paths는 main이 확인한 이 PC의 경로, folder는 서버의 폴더 */
    lookUpload: (serverId: string, folder: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, up.prepare(folder, paths)),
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
