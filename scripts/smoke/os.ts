// 설치, 화면 사진, 진짜 키 누르기. 버려지는 CI 기계에서만 쓴다
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, win32 } from 'node:path'
import { installPlace } from './guard'

const windows = process.platform === 'win32'
const run = (command: string, args: string[]): string => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 })
const powershell = (script: string): string => run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script])

/** 설치하고 실행 파일의 경로를 돌려준다. 맥은 dmg에서 복사, Windows는 조용히 설치 */
export function install(dist: string): string {
  const installer = readdirSync(dist).find((file) => file.endsWith(windows ? '.exe' : '.dmg'))
  if (!installer) throw new Error(`설치 파일이 없어요: ${dist}`)
  const path = resolve(dist, installer)
  if (windows) {
    execFileSync(path, ['/S'], { timeout: 180_000 })
    const exe = win32.join(installPlace('win32', process.env)!, 'InfraDesk.exe')
    if (!existsSync(exe)) throw new Error(`설치한 곳에 실행 파일이 없어요: ${exe}`)
    // 시작 메뉴와 바탕화면 바로 가기, 제거 프로그램
    for (const file of [
      join(process.env['APPDATA']!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'InfraDesk.lnk'),
      join(process.env['USERPROFILE']!, 'Desktop', 'InfraDesk.lnk'),
      join(exe, '..', 'Uninstall InfraDesk.exe')
    ]) if (!existsSync(file)) throw new Error(`없어요: ${file}`)
    return exe
  }
  const mount = mkdtempSync(join(tmpdir(), 'infradesk-dmg-'))
  run('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, path])
  try {
    run('ditto', [join(mount, 'InfraDesk.app'), installPlace('darwin', process.env)!])
  } finally {
    run('hdiutil', ['detach', mount])
    rmSync(mount, { recursive: true, force: true })
  }
  return `${installPlace('darwin', process.env)}/Contents/MacOS/InfraDesk`
}

/** 설치하지 않은 폴더 빌드의 실행 파일 */
export function unpacked(dir: string): string {
  return resolve(dir, windows ? join('win-unpacked', 'InfraDesk.exe') : join('mac-arm64', 'InfraDesk.app', 'Contents', 'MacOS', 'InfraDesk'))
}

/** 앱이 화면을 그리는 프로세스를 띄웠는지. 디버깅 통로 없이 "켜졌다"를 보는 방법 */
export function hasRenderer(pid: number): boolean {
  const list = windows
    ? powershell(`Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { $_.CommandLine }`)
    : run('ps', ['-axo', 'ppid=,command=']).split('\n').filter((line) => Number(line.trim().split(' ')[0]) === pid).join('\n')
  return list.includes('--type=renderer')
}

/** 화면 전체를 찍는다. 창 버튼까지 보이게 */
export function screenshot(file: string): void {
  if (!windows) return void run('screencapture', ['-x', file])
  powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Left, $area.Top, 0, 0, $image.Size)
    $image.Save('${file.replaceAll("'", "''")}')`)
}

/** Windows의 진짜 키 입력. 메뉴의 단축키는 CDP의 입력으로는 눌리지 않는다. keys는 SendKeys의 표기 */
export function pressKeys(pid: number, keys: string): void {
  powershell(`Add-Type -AssemblyName System.Windows.Forms
    if (-not (New-Object -ComObject WScript.Shell).AppActivate(${pid})) { throw '창을 앞으로 가져오지 못했어요' }
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait('${keys}')`)
}
