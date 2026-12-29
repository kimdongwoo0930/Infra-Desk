// 폴더 아래의 모든 이름. 앱이나 서버가 임시 폴더를 지우는 것을 기다리며 읽는 곳에서 쓴다
import { existsSync, readdirSync } from 'node:fs'

/** 안쪽 폴더가 읽는 사이에 없어지면 다시 읽는 횟수 */
const TRIES = 50

/**
 * dir 아래의 상대 경로. readdirSync(recursive)는 바깥의 목록을 읽은 뒤 안쪽을 열기 전에 그것이 지워지면 ENOENT를
 * 던진다. 그때는 처음부터 다시 읽는다. dir이 없으면 던진다(빈 목록으로 답하면 '지워짐'이 거짓으로 맞는다)
 */
export function namesUnder(dir: string): string[] {
  for (let left = TRIES; ; left--) {
    try {
      return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    } catch (error) {
      const { code, path } = error as NodeJS.ErrnoException
      // Windows는 지우는 중인 폴더를 열면 EPERM이나 EBUSY를 준다. 맨 위에서 난 것은 그런 것으로 보지 않는다
      const vanishing = code === 'ENOENT' || ((code === 'EPERM' || code === 'EBUSY') && path !== undefined && path !== dir)
      if (!vanishing || left <= 1 || !existsSync(dir)) throw error
      // 쉬지 않으면 다 지워지기 전에 횟수를 다 쓴다. 정말 권한이 없는 폴더는 끝내 던진다
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1)
    }
  }
}
