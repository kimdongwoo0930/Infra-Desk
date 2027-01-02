// Windows에서 화면에 맥의 말이 남지 않는지. 화면 소스의 글을 훑는다
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AGENT_FAILURE } from '../../src/main/ssh/check/reasons'
import { osTextFor } from '../../src/shared/config/os'
import { shortcutText } from '../../src/shared/config/shortcuts'

/** chmod는 사용자에게 보이는 명령(`chmod 600`)만 */
const MAC_WORDS = /\bMac\b|macOS|맥(?!락)|⌘|⌥|⇧|키체인|Finder|chmod \d/

/** 맥의 말이 있어도 되는 줄. 파일: 그 줄의 일부 → 까닭 */
const ALLOWED: [string, string, string][] = [
  ['main/ssh/check/reasons.ts', '서버가 맥이면', '서버가 맥일 때의 안내'],
  ['main/ssh/files/files.ts', "'mac-protected': '맥이", '서버가 맥일 때의 안내'],
  ['main/ssh/files/work.ts', "'mac-protected': '맥이", '서버가 맥일 때의 안내'],
  ['main/ssh/transfer/upload/prepare.ts', "'mac-protected', '맥이", '서버가 맥일 때의 안내'],
  ['features/sudo/macHow.ts', '그 맥의 시스템 설정', '서버가 맥일 때의 안내'],
  ['commands/pc/unix/keys.ts', 'chmod 600', '맥과 리눅스에서만 고른다'],
  ['main/containers/troubles.ts', '맥의 키체인을', '서버가 맥일 때 docker가 낸 까닭'],
  ['commands/server/mac/facts.ts', 'isMacOs', '서버가 맥인지 가리는 것. 화면의 글이 아니다'],
  ['shared/config/os.ts', 'mac ?', '맥의 글'],
  ['features/settings/items.ts', "'markDownloads'", '맥에서만 넣는 설정'],
  ['features/transfer/store.ts', '열 때 macOS가 확인해요', '맥에서 표시를 붙였을 때만 뜨는 알림'],
  ['features/settings/items.ts', 'MODIFIERS', '찾기가 두 모양을 같이 보게'],
  ['features/settings/items.ts', '[⌘⌥⇧]', '찾기가 두 모양을 같이 보게'],
  ['shared/config/os.ts', "? '비밀번호와 키 암호는 macOS 키체인에만", '맥의 글'],
  ['shared/config/os.ts', "? '키 내용은", '맥의 글'],
  ['shared/config/os.ts', "? '키체인에", '맥의 글'],
  ['shared/config/shortcuts.ts', 'if (mac) return', '맥의 글'],
  ['features/terminal/selectHint.ts', "mac ? '⌥'", '맥의 글'],
  // 개발 실행에서만 보이는 글과 콘솔에만 적는 글
  ['main/importFrom/tailscale/parse.ts', "macos: 'macOS'", 'Tailscale 목록의 다른 기기 OS 이름'],
  ['main/ipc/services.ts', 'console.warn', '콘솔']
]

/** 주석을 뺀 줄 */
const code = (text: string): string[] =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''))

test('화면과 main의 글에 맥의 말은 맥의 갈래에만 있다', () => {
  const root = fileURLToPath(new URL('../../src', import.meta.url))
  const found: string[] = []
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const file = name.replaceAll('\\', '/')
    // mocks와 gallery는 빌드한 앱에 없다
    if (!/\.tsx?$/.test(file) || file.includes('/mocks/') || file.includes('/gallery/')) continue
    for (const line of code(readFileSync(join(root, name), 'utf8'))) {
      if (!MAC_WORDS.test(line)) continue
      if (!ALLOWED.some(([end, part]) => file.endsWith(end) && line.includes(part))) found.push(`${file}: ${line.trim()}`)
    }
  }
  assert.deepEqual(found, [])
})

test('화면과 main의 글에 "이 PC"를 그대로 적지 않는다. 맥에서는 "이 Mac"이다', () => {
  const root = fileURLToPath(new URL('../../src', import.meta.url))
  const found: string[] = []
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const file = name.replaceAll('\\', '/')
    // shared/config/os.ts의 맥이 아닌 갈래는 늘 PC다
    if (!/\.tsx?$/.test(file) || file.includes('/mocks/') || file.includes('/gallery/') || file.endsWith('shared/config/os.ts')) continue
    for (const line of code(readFileSync(join(root, name), 'utf8'))) if (line.includes('이 PC')) found.push(`${file}: ${line.trim()}`)
  }
  assert.deepEqual(found, [])
})

test('Windows의 글에는 맥의 말이 없다', () => {
  for (const testData of [false, true]) {
    for (const [key, value] of Object.entries(osTextFor('windows', testData))) assert.doesNotMatch(value, MAC_WORDS, key)
  }
  assert.doesNotMatch(shortcutText('toggleRight', 'windows'), MAC_WORDS)
  assert.doesNotMatch(AGENT_FAILURE.missing('windows').hints.join(' '), MAC_WORDS)
})
