// 받은 파일에 "인터넷에서 받음" 표시를 붙인다(맥만). 못 붙여도 받기는 그대로 끝난다
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { markDownloadCommand } from '../commands/pc'
import { markTimeoutMs } from '../config/transfer'
import { codeOf } from './downloadFolder'

/** 붙였으면 true */
export type Marker = (path: string) => Promise<boolean>

export function createMarker(command = markDownloadCommand, timeoutMs = markTimeoutMs): Marker {
  /** 네트워크 디스크에서는 파일마다 실패한다. 한 번만 남긴다 */
  let warned = false
  return async (path) => {
    const made = command(path, Math.floor(Date.now() / 1000), randomUUID())
    if (!made) return false
    const failed = await new Promise<unknown>((done) => {
      try {
        execFile(made.file, made.args, { timeout: timeoutMs }, (error) => done(error))
      } catch (error) {
        done(error)
      }
    })
    if (!failed) return true
    // 오류 글에는 경로가 들어 있다. 코드만
    if (!warned) console.warn('받은 파일에 "인터넷에서 받음" 표시를 붙이지 못했어요', codeOf(failed) ?? '')
    warned = true
    return false
  }
}
