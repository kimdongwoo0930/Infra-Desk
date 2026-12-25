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
