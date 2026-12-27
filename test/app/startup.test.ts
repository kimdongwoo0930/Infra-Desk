import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { APP_INDEX, assetPath, isAppUrl } from '../../src/main/app/appPath'
import { dataFolderName, probeDir, sameFolder } from '../../src/main/app/dataFolderCheck'
import { usePlatform } from '../../src/main/system/platform'
import { devServer } from '../../src/shared/config/devServer'
import { tempDir, unixModes } from '../helpers/temp'

// 두 OS의 규칙을 어느 OS에서든 돌린다
for (const [name, root, sep] of [['linux', '/app/out/renderer', '/'], ['win32', 'C:\\app\\out\\renderer', '\\']] as const) {
  test(`app:// 주소는 화면 폴더 안의 파일만 가리킨다 (${name})`, (t) => {
    t.after(usePlatform(name))
    assert.equal(assetPath(root, APP_INDEX), `${root}${sep}index.html`)
    assert.equal(assetPath(root, 'app://infradesk/assets/a.js?v=1#x'), `${root}${sep}assets${sep}a.js`)
    // URL이 먼저 정리한 ..은 폴더 안에 머문다. 드라이브 글자와 //는 폴더 안의 이름이 되거나 거절된다
    for (const url of [
      'app://infradesk/../../etc/passwd',
      'app://infradesk/%2e%2e/%2e%2e/etc/passwd',
      'app://infradesk/C:/Windows/win.ini',
      'app://infradesk/C%3a%2fWindows%2fwin.ini',
      'app://infradesk/C:secret',
      'app://infradesk/%2f%2fevil%2fshare%2fx'
    ]) {
      const found = assetPath(root, url)
      assert.ok(found === null || found.startsWith(`${root}${sep}`), `${url} → ${found}`)
    }
    for (const url of [
      'app://infradesk/..%2f..%2fetc%2fpasswd',
      'app://infradesk/assets%2f..%2f..%2f..%2fsecrets.json',
      'app://infradesk/..%5c..%5csecrets.json',
      'app://infradesk/assets%5c..%5c..%5csecrets.json',
      'app://infradesk/C:%5cWindows%5cwin.ini',
      'app://infradesk/%00',
      'app://infradesk/%zz',
      'app://infradesk/',
      'app://other/index.html',
      'file:///etc/passwd'
    ]) {
      assert.equal(assetPath(root, url), null, url)
    }
  })
}

test('우리 화면의 주소만 받는다', () => {
  assert.equal(isAppUrl(APP_INDEX), true)
  assert.equal(isAppUrl('file:///app/out/renderer/index.html'), false)
  assert.equal(isAppUrl('app://infradesk.evil/index.html'), false)
  assert.equal(isAppUrl('http://localhost:5173/', 'http://localhost:5173/'), true)
  assert.equal(isAppUrl('http://localhost:5174/', 'http://localhost:5173/'), false)
  assert.equal(isAppUrl(APP_INDEX, 'http://localhost:5173/'), false)
})

test('데이터 폴더에 쓸 수 없으면 이유를 말하고, 쓸 수 있으면 흔적을 남기지 않는다', () => {
  const root = tempDir()
  const dir = join(root, 'data')
  assert.equal(probeDir(dir), null)
  assert.deepEqual(readdirSync(dir), [])
  writeFileSync(join(root, 'file'), 'x')
  assert.match(probeDir(join(root, 'file'))!, /파일|같은 이름/)
  assert.match(probeDir(join(root, 'file', 'under'))!, /파일/)
  // Windows에는 폴더를 못 쓰게 하는 chmod가 없음
  if (!unixModes) return
  mkdirSync(join(root, 'closed'), { mode: 0o500 })
  chmodSync(join(root, 'closed'), 0o500)
  assert.match(probeDir(join(root, 'closed', 'data'))!, /권한/)
  chmodSync(join(root, 'closed'), 0o700)
})

test('설치한 앱, 개발 실행, 예시는 데이터 폴더가 다르다', () => {
  assert.deepEqual(
    [dataFolderName(true, false), dataFolderName(false, false), dataFolderName(false, true)],
    ['InfraDesk-App', 'InfraDesk-App-dev', 'InfraDesk-App-mock']
  )
})

test('링크, 대소문자, 끝의 /가 달라도 같은 폴더로 본다', () => {
  const root = tempDir()
  const normal = join(root, 'InfraDesk-App')
  const other = join(root, 'other')
  // 아직 없을 때
  assert.equal(sameFolder(`${normal}/`, normal), true)
  // 리눅스의 파일 시스템은 대소문자를 가려서 다른 폴더다 (앱은 맥과 Windows에서만 돈다)
  assert.equal(sameFolder(join(root, 'infradesk-app'), normal), process.platform !== 'linux')
  symlinkSync(root, `${root}-link`)
  assert.equal(sameFolder(join(`${root}-link`, 'InfraDesk-App'), normal), true)
  assert.equal(sameFolder(other, normal), false)
  // 있을 때
  mkdirSync(normal)
  mkdirSync(other)
  symlinkSync(normal, join(root, 'alias'))
  assert.equal(sameFolder(join(root, 'alias'), normal), true)
  assert.equal(sameFolder(other, normal), false)
})

test('개발 서버는 평소, 예시, 따로 정한 폴더가 모두 다른 포트와 캐시를 쓰고 5173은 안 쓴다', () => {
  const all = [false, true].flatMap((session) => [false, true].map((mock) => devServer(mock, session)))
  assert.equal(new Set(all.map((s) => s.port)).size, 4)
  assert.equal(new Set(all.map((s) => s.cacheDir)).size, 4)
  assert.ok(!all.some((s) => s.port === 5173))
})

test('부모(개발 서버)가 사라지면 알리고, 살아 있는 동안에는 알리지 않는다', async () => {
  const dir = tempDir()
  const out = join(dir, 'out')
  const watcher = new URL('../../src/main/dev/devParent.ts', import.meta.url).href
  // 자식도 확장자 없는 import를 찾을 수 있어야 한다
  const register = new URL('../helpers/register.mjs', import.meta.url).href
  // 부모 → 자식. 자식은 부모를 지켜보다가 사라지면 파일에 적고 끝난다
  const child = `import { writeFileSync } from 'node:fs'
    import { watchParent } from ${JSON.stringify(watcher)}
    watchParent(() => { writeFileSync(${JSON.stringify(out)}, 'gone'); process.exit(0) }, 20)
    console.log('ready')
    setTimeout(() => process.exit(1), 10000)`
  // Windows에서는 떼어 놓지(detached) 않은 자식이 부모와 함께 죽어서, 지켜보는 것을 시험할 수 없다
  const parent = spawn(process.execPath, [
    '-e',
    `require('node:child_process').spawn(process.execPath, ['--import', ${JSON.stringify(register)}, '--input-type=module', '-e', ${JSON.stringify(child)}], { stdio: 'inherit', detached: true, windowsHide: true })
     setInterval(() => {}, 1000)`
  ])
  await once(parent.stdout, 'data')
  await sleep(200)
  assert.equal(existsSync(out), false)
  parent.kill('SIGKILL')
  for (let i = 0; i < 100 && !existsSync(out); i++) await sleep(50)
  assert.equal(readFileSync(out, 'utf8'), 'gone')
})
