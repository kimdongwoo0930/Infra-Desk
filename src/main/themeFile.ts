// 창을 만들기 전에 테마를 알 수 있게, 마지막으로 저장한 테마를 작은 파일에 둔다.
// 설정의 원본은 화면 쪽이고 이 파일은 켤 때의 첫 색을 정하는 데만 쓴다
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { ThemeName } from '../shared/bridge'

const VERSION = 1

const themePath = (): string => join(app.getPath('userData'), 'theme.json')

/** 파일이 없거나 깨졌으면 다크 */
export function readTheme(): ThemeName {
  try {
    const data = JSON.parse(readFileSync(themePath(), 'utf8')) as { version?: unknown; theme?: unknown }
    return data.version === VERSION && data.theme === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function writeTheme(theme: ThemeName): void {
  const path = themePath()
  try {
    writeFileSync(`${path}.tmp`, JSON.stringify({ version: VERSION, theme }))
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    // 저장하지 못하면 다음에 켤 때 첫 색만 다크가 된다
    console.error('테마를 저장하지 못했어요', error)
  }
}
