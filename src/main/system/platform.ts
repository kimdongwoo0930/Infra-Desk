// OS를 묻는 곳은 여기 하나다. 테스트에서는 usePlatform으로 바꿔 끼운다
import { posix, win32 } from 'node:path'
import type { Os } from '../../shared/config/os'

export interface Platform {
  os: Os
  /** 사용자가 적는 경로를 다루는 방식 */
  path: typeof posix
  /** 600·700 같은 권한이 뜻이 있는지. 없으면 바꾸지도, 괜찮다고 말하지도 않는다 */
  hasFileModes: boolean
  /** 경로의 대소문자를 구분하지 않음 */
  foldsCase: boolean
  /** 백신 등이 파일을 잡고 있어서 바꿔치기가 잠깐 실패할 수 있으면, 다시 해 보는 횟수 */
  renameRetries: number
}

export function platformOf(name: string): Platform {
  const windows = name === 'win32'
  return {
    os: windows ? 'windows' : name === 'darwin' ? 'mac' : 'linux',
    path: windows ? win32 : posix,
    hasFileModes: !windows,
    foldsCase: windows,
    renameRetries: windows ? 6 : 0
  }
}

let current = platformOf(process.platform)

export const platform = (): Platform => current

/** 테스트용. 돌려주는 함수를 부르면 원래대로 */
export function usePlatform(name: string, overrides: Partial<Platform> = {}): () => void {
  const before = current
  current = { ...platformOf(name), ...overrides }
  return () => {
    current = before
  }
}

/** 화면과 메뉴에 알려 주는 OS. 개발 때만 `INFRADESK_OS=windows`로 화면을 흉내 낸다. 파일을 다루는 platform()은 그대로다 */
export const shownOs = (packaged: boolean, env: NodeJS.ProcessEnv = process.env): Os =>
  !packaged && env['INFRADESK_OS'] === 'windows' ? 'windows' : platform().os
