// 설치 파일의 설정. 만들어 보지 않고 볼 수 있는 것
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
// @ts-expect-error 타입이 없는 스크립트
import { releaseNotes } from '../../scripts/release/notes.mjs'
import { APP_ID } from '../../src/shared/config/appId'

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const builder = read('electron-builder.yml')

test('appId는 앱이 Windows에 알리는 것과 같다', () => {
  assert.match(builder, new RegExp(`^appId: ${APP_ID.replaceAll('.', '\\.')}\\r?$`, 'm'))
})

test('파일 이름은 옛 프로토타입의 InfraDesk-macOS.dmg와 다르다', () => {
  assert.match(builder, /artifactName: InfraDesk-\$\{version\}-mac-arm64\.dmg/)
  assert.match(builder, /artifactName: InfraDesk-\$\{version\}-windows-x64\.exe/)
  assert.doesNotMatch(builder.replace(/#.*$/gm, ''), /InfraDesk-macOS/)
})

test('electron-builder와 fuse 도구는 정확한 버전으로 고정', () => {
  const { devDependencies } = JSON.parse(read('package.json')) as { devDependencies: Record<string, string> }
  for (const name of ['electron-builder', '@electron/fuses', '@electron/asar']) assert.match(devDependencies[name]!, /^\d+\.\d+\.\d+$/, name)
})

test('릴리스 본문은 그 버전 칸. 아직 "다음 버전"이거나 태그가 다르면 멈춘다', () => {
  const log = '# 바뀐 점\n\n## 0.0.2\n\n- 새 것\n\n## 0.0.1\n\n- 첫 것\n'
  assert.equal(releaseNotes('v0.0.2', '0.0.2', log), '- 새 것')
  assert.equal(releaseNotes('v0.0.1', '0.0.1', log), '- 첫 것')
  assert.throws(() => releaseNotes('v0.0.2', '0.0.1', log), /달라요/)
  assert.throws(() => releaseNotes('v0.0.1', '0.0.1', '## 다음 버전\n\n- 첫 것\n'), /칸이 없어요/)
})
