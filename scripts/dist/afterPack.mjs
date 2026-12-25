// electron-builder가 파일을 모은 뒤, 서명하기 앞
import { execFileSync } from 'node:child_process'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { flipFuses } from '@electron/fuses'
import { FUSE_CONFIG } from './fuses.mjs'

/** Electron의 기본 Info.plist에 있지만 앱이 쓰지 않는 것 */
const UNUSED = [
  'NSAudioCaptureUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
  'NSCameraUsageDescription',
  'NSMicrophoneUsageDescription'
]

export default async function afterPack({ appOutDir, electronPlatformName, packager }) {
  const name = packager.appInfo.productFilename
  const mac = electronPlatformName === 'darwin'
  const target = join(appOutDir, mac ? `${name}.app` : `${name}.exe`)
  if (mac) {
    const plist = join(target, 'Contents', 'Info.plist')
    const keys = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }))
    for (const key of UNUSED) if (key in keys) execFileSync('plutil', ['-remove', key, plist])
    // electronLanguages는 en_GB 같은 변형을 남긴다. 화면 언어 파일은 ko와 en만
    for (const resources of [
      join(target, 'Contents', 'Resources'),
      join(target, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources')
    ])
      for (const file of readdirSync(resources))
        if (file.endsWith('.lproj') && !['en.lproj', 'ko.lproj'].includes(file)) rmSync(join(resources, file), { recursive: true })
  }
  await flipFuses(target, FUSE_CONFIG)
}
