import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { APP_INDEX, assetPath, isAppUrl } from '../src/main/appPath'
import { probeDir, sameFolder } from '../src/main/startCheck'
import { tempDir } from './temp'

test('app:// 주소는 화면 폴더 안의 파일만 가리킨다', () => {
  const root = '/app/out/renderer'
  assert.equal(assetPath(root, APP_INDEX), `${root}/index.html`)
  assert.equal(assetPath(root, 'app://infradesk/assets/a.js?v=1#x'), `${root}/assets/a.js`)
  // URL이 먼저 정리한 ..은 폴더 안에 머문다
  for (const url of ['app://infradesk/../../etc/passwd', 'app://infradesk/%2e%2e/%2e%2e/etc/passwd']) {
    assert.ok(assetPath(root, url)!.startsWith(`${root}/`), url)
  }
  for (const url of [
    'app://infradesk/..%2f..%2fetc%2fpasswd',
    'app://infradesk/assets%2f..%2f..%2f..%2fsecrets.json',
    'app://infradesk/..%5c..%5csecrets.json',
    'app://infradesk/%00',
    'app://infradesk/%zz',
    'app://infradesk/',
    'app://other/index.html',
    'file:///etc/passwd'
  ]) {
    assert.equal(assetPath(root, url), null, url)
  }
})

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
  mkdirSync(join(root, 'closed'), { mode: 0o500 })
  chmodSync(join(root, 'closed'), 0o500)
  assert.match(probeDir(join(root, 'closed', 'data'))!, /권한/)
  chmodSync(join(root, 'closed'), 0o700)
})

test('링크, 대소문자, 끝의 /가 달라도 같은 폴더로 본다', () => {
  const root = tempDir()
  const normal = join(root, 'InfraDesk-App')
  const other = join(root, 'other')
  // 아직 없을 때
  assert.equal(sameFolder(`${normal}/`, normal), true)
  assert.equal(sameFolder(join(root, 'infradesk-app'), normal), true)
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
