// 창을 만들기 전의 확인. Electron을 가져오지 않는다
import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, openSync, realpathSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { platform } from '../system/platform'
import { ensureDir, errorCode, reasonOf } from '../store/jsonDoc'
import { writeProbeBytes } from '../config/files'

/**
 * 데이터 폴더 이름. 설치한 앱과 개발 실행은 키체인 항목이 달라 서로의 비밀값을 못 읽고,
 * 개발 중인 새 형식이 평소 데이터를 바꾸면 안 돼서 나눈다. 예전 Swing 앱의 "InfraDesk"와도 다르게
 */
export const DATA_FOLDERS = { installed: 'InfraDesk-App', dev: 'InfraDesk-App-dev', mock: 'InfraDesk-App-mock' } as const

export const dataFolderName = (packaged: boolean, mock: boolean): string =>
  DATA_FOLDERS[packaged ? 'installed' : mock ? 'mock' : 'dev']

/**
 * 데이터 폴더를 만들고 실제로 써 본다. 못 쓰면 이유를 돌려준다.
 * 잠금을 부르기 전에 해야 "이미 켜져 있음"과 구분된다
 */
export function probeDir(dir: string): string | null {
  const probe = platform().path.join(dir, `.write-check-${randomBytes(4).toString('hex')}`)
  try {
    ensureDir(dir)
    const handle = openSync(probe, 'wx', 0o600)
    try {
      // 빈 파일은 디스크가 가득 차도 만들어진다
      writeSync(handle, Buffer.alloc(writeProbeBytes, 1))
      fsyncSync(handle)
    } finally {
      closeSync(handle)
      unlinkSync(probe)
    }
    return null
  } catch (error) {
    // 폴더를 만들 자리에 파일이 있으면 EEXIST
    return reasonOf(errorCode(error) === 'EEXIST' ? { code: 'ENOTDIR' } : error)
  }
}

/** 있는 데까지 링크를 따라간 경로 */
function resolved(path: string): string {
  const paths = platform().path
  const full = paths.resolve(path)
  try {
    return realpathSync(full)
  } catch {
    const parent = paths.dirname(full)
    return parent === full ? full : paths.join(resolved(parent), paths.basename(full))
  }
}

/** 같은 폴더를 가리키는지. 링크, 대소문자, 끝의 /가 달라도 */
export function sameFolder(a: string, b: string): boolean {
  try {
    const first = statSync(a)
    const second = statSync(b)
    return first.dev === second.dev && first.ino === second.ino
  } catch {
    // 아직 없는 폴더. 맥과 Windows의 기본 디스크는 대소문자를 구분하지 않는다
    const fold = platform().os === 'linux' ? (s: string) => s : (s: string) => s.toLowerCase()
    return fold(resolved(a)) === fold(resolved(b))
  }
}
