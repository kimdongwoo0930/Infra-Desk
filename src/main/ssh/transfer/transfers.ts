// 전송의 차림: 목록(queue.ts)에 방향마다의 훑기를 붙인다. Electron을 가져오지 않는다
import { lstat } from 'node:fs/promises'
import type { Result } from '../../../shared/models/result'
import type { DownloadLook } from '../../../shared/models/transfer'
import { fail } from '../../../shared/rules/serverRules'
import { createDownloads, type DownloadOptions } from './download'
import { createQueue, type QueueOptions } from './queue'

export interface TransfersOptions extends QueueOptions, Omit<DownloadOptions, 'data' | 'use'> {}

export function createTransfers(options: TransfersOptions) {
  const queue = createQueue(options)
  const downloads = createDownloads({ ...options, use: queue.use })
  const { revealPath, reveal, use: _use, closeAll, look, ...rest } = queue

  return {
    ...rest,
    look: (serverId: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, downloads.prepare(paths)),
    async reveal(id: number): Promise<Result<void>> {
      const path = revealPath(id)
      if (!path || !(await lstat(path).catch(() => undefined))) return fail('not-found', '받은 것을 찾을 수 없어요')
      reveal(path)
      return { ok: true, value: undefined }
    },
    /** 앱이 꺼진다. 받던 임시 파일은 바로 지운다 */
    closeAll(): void {
      closeAll()
      downloads.closeAll()
    }
  }
}

export type Transfers = ReturnType<typeof createTransfers>
