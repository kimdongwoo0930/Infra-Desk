// 테스트는 임시 폴더만 쓴다
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

/**
 * 셸이나 tmux를 끝낸 직후에는 아직 파일(.bash_history 등)을 쓰는 중일 수 있다.
 * 그때 지우면 ENOTEMPTY라, 잠깐씩 기다렸다 다시 지운다
 */
export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'infradesk-test-'))
  after(() => removeDir(dir))
  return dir
}

/** 700·600 같은 권한을 보는 단언은 이때만. Windows에는 유닉스 파일 권한이 없음 */
export const unixModes = process.platform !== 'win32'
