// 만든 설치 파일과 앱을 켜지 않고 확인한다: node scripts/dist/verify.mjs [dist 폴더]
// 맥에서는 맥의 것을, Windows에서는 Windows의 것을 본다
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import { getCurrentFuseWire } from '@electron/fuses'
import { fuseName, FUSES } from './fuses.mjs'

const mac = process.platform === 'darwin'
const dist = resolve(process.argv[2] ?? 'dist')
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const failures = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(label)
}
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' })

const installer = `InfraDesk-${version}-${mac ? 'mac-arm64.dmg' : 'windows-x64.exe'}`
const found = readdirSync(dist).filter((file) => /\.(dmg|exe)$/.test(file))
check(found.length === 1 && found[0] === installer, '설치 파일 이름', found.join(', '))
if (existsSync(join(dist, installer))) check(true, '설치 파일 크기', `${(statSync(join(dist, installer)).size / 1024 / 1024).toFixed(1)} MB`)

const app = mac ? join(dist, 'mac-arm64', 'InfraDesk.app') : join(dist, 'win-unpacked')
const resources = mac ? join(app, 'Contents', 'Resources') : join(app, 'resources')

// asar에 담긴 것
const asar = join(resources, 'app.asar')
const files = listPackage(asar).map((file) => file.replaceAll('\\', '/'))
const allowed = /^\/(package\.json|out(\/.*)?|node_modules(\/(ssh2|asn1|bcrypt-pbkdf|safer-buffer|tweetnacl)(\/.*)?)?)$/
const extra = files.filter((file) => !allowed.test(file) || /\.(map|ts|tsx)$/.test(file) || /\/(tests?|examples)(\/|\.js$)/.test(file))
check(extra.length === 0, 'asar에는 out, package.json, 실행 의존성만', extra.slice(0, 10).join(', '))
check(files.includes('/out/main/index.js') && files.includes('/node_modules/ssh2/lib/index.js'), 'asar에 main과 ssh2가 있음')
// 켜 보기용 빌드(--mode smoke)는 디버깅 통로가 열린다. 내보내는 것에 섞이지 않았는지
const main = files.filter((file) => /^\/out\/main\/.*\.js$/.test(file)).map((file) => extractFile(asar, join(...file.slice(1).split('/'))).toString('utf8')).join('\n')
check(!main.includes('infradesk-smoke-build') && main.includes('remote-debugging-port'), '디버깅 통로를 닫는 빌드')
const native = [...files, ...readdirSync(resources, { recursive: true })].filter((file) => String(file).endsWith('.node'))
check(native.length === 0, '네이티브 모듈(.node) 없음', native.join(', '))
check(!existsSync(join(resources, 'app.asar.unpacked')), 'asar 밖에 푼 파일 없음')
check(readFileSync(join(resources, 'licenses.txt'), 'utf8').includes('SIL OPEN FONT LICENSE'), '라이선스 글(글꼴 OFL 포함)')

// fuse. 값은 '0'(48)이 꺼짐, '1'(49)이 켜짐
const wire = await getCurrentFuseWire(mac ? app : join(app, 'InfraDesk.exe'))
for (const [index, wanted] of Object.entries(FUSES))
  check(wire[index] === (wanted ? 49 : 48), `fuse ${fuseName(Number(index))}`, wanted ? '켬' : '끔')
const known = Object.keys(wire).filter((key) => key !== 'version')
check(known.length === Object.keys(FUSES).length, '모든 fuse를 정함', `${known.length}개`)

if (mac) {
  const plist = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')]))
  check(plist.CFBundleIdentifier === 'io.github.kimdongwoo0930.infradesk', 'appId', plist.CFBundleIdentifier)
  check(plist.CFBundleShortVersionString === version, '버전', plist.CFBundleShortVersionString)
  check(Boolean(plist.NSLocalNetworkUsageDescription), '로컬 네트워크 설명 글')
  const unused = Object.keys(plist).filter((key) => /Camera|Microphone|Bluetooth|AudioCapture/.test(key))
  check(unused.length === 0, '쓰지 않는 권한 설명 글 없음', unused.join(', '))

  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
  check(true, 'codesign --verify --deep --strict')
  // codesign은 설명을 stderr에 쓴다
  const info = run('sh', ['-c', 'codesign -dv "$1" 2>&1', 'sh', app])
  check(/Signature=adhoc/.test(info) && !/runtime/.test(info), '임시 서명, hardened runtime 끔')

  const languages = run('find', [app, '-name', '*.lproj']).split('\n').filter(Boolean)
  const others = languages.filter((path) => !/\/(en|ko)\.lproj$/.test(path))
  check(others.length === 0, '언어 파일은 ko, en만', others.join(', '))

  const mount = mkdtempSync(join(tmpdir(), 'infradesk-dmg-'))
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, join(dist, installer)], { stdio: 'ignore' })
  try {
    check(existsSync(join(mount, 'InfraDesk.app')), 'dmg 안에 InfraDesk.app')
    check(readlinkSync(join(mount, 'Applications')) === '/Applications', 'dmg 안에 Applications 바로 가기')
  } finally {
    execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' })
    rmSync(mount, { recursive: true, force: true })
  }
} else {
  const locales = readdirSync(join(app, 'locales')).sort()
  check(locales.join() === 'en-US.pak,ko.pak', '언어 파일은 ko, en만', locales.join(', '))
}

if (failures.length > 0) {
  console.error(`실패 ${failures.length}개`)
  process.exit(1)
}
