// 디버깅 통로: 지우는 것, 배포 빌드만 지우지 않는 일이 없게 하는 것
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { closeDebugging } from '../../src/main/app/debugGuard'

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('포트와 파이프 스위치를 모두 지운다', () => {
  const removed: string[] = []
  closeDebugging({ removeSwitch: (name) => void removed.push(name) }, ['InfraDesk'], false)
  assert.deepEqual(removed, ['remote-debugging-port', 'remote-debugging-pipe'])
})

test('인자로 온 스위치는 disable-gpu만 남기고 지운다', () => {
  const removed = (argv: string[], windows: boolean): string[] => {
    const names: string[] = []
    closeDebugging({ removeSwitch: (name) => void names.push(name) }, argv, windows)
    return names.slice(2)
  }
  const argv = ['/Applications/InfraDesk.app/Contents/MacOS/InfraDesk', '--js-flags=--expose-gc', '-enable-blink-features=MojoJS', '--disable-gpu', '--updated', '/Users/me/file', '--']
  assert.deepEqual(removed(argv, false), ['js-flags', 'enable-blink-features', 'updated'])
  assert.deepEqual(removed(['InfraDesk', ' --no-sandbox', '\t--js-flags=x', '\n  -enable-logging  '], false), ['no-sandbox', 'js-flags', 'enable-logging'])
  assert.deepEqual(removed(['InfraDesk.exe', ' /No-Sandbox', '\t--Disable-GPU'], true), ['no-sandbox'])
  assert.deepEqual(removed(['InfraDesk.exe', '/JS-Flags=x', '--Disable-GPU', '-Enable-Blink-Features=MojoJS'], true), ['js-flags', 'enable-blink-features'])
})

test('푸는 조건은 만들 때의 상수 하나. 켤 때의 환경변수·인자·파일은 보지 않는다', () => {
  assert.match(read('electron.vite.config.mts'), /const debugBuild = command === 'serve' \? 'dev' : mode === 'smoke' \? 'smoke' : 'none'\n/)
  assert.match(read('src/main/index.ts'), /^if \(__DEBUG_BUILD__ === 'none'\) closeDebugging\(app\.commandLine, process\.argv, platform\(\)\.os === 'windows'\)$/m)
  assert.doesNotMatch(read('src/main/app/debugGuard.ts'), /process\.|readFile|isPackaged/)
  // 설치 파일을 만드는 명령은 smoke 모드가 아니다
  for (const [name, script] of Object.entries(JSON.parse(read('package.json')).scripts as Record<string, string>)) {
    assert.doesNotMatch(script, /smoke/, name)
  }
})

test('켜 보기용 빌드는 설치 파일을 올린 뒤에, 다른 폴더에, 설치 파일 없이 만든다', () => {
  const build = read('.github/workflows/build.yml')
  assert.match(build, /verify\.mjs dist[\s\S]*name: installer-[\s\S]*electron-vite build --mode smoke\n\s+npx electron-builder .* --dir -c\.directories\.output=dist-smoke --publish never\n[\s\S]*smoke\.ts dist smoke-shots dist-smoke\n/)
  assert.equal(build.match(/--mode smoke/g)?.length, 1)
  // 올리는 것에 그 폴더가 없다
  assert.doesNotMatch(build.replace(/.*(electron-builder|smoke\.ts).*/g, ''), /dist-smoke/)
  assert.match(read('scripts/dist/verify.mjs'), /infradesk-smoke-build/)
})
