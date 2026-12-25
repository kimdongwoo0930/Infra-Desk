// 테스트는 임시 폴더만 쓴다
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'infradesk-test-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 700·600 같은 권한을 보는 단언은 이때만. Windows에는 유닉스 파일 권한이 없음 */
export const unixModes = process.platform !== 'win32'
