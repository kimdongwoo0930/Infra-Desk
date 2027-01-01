// 앱을 다시 켜면 되살리는 탭의 종류. 적는 쪽, 읽는 쪽, 되살리는 쪽이 모두 여기를 본다.
// 새 탭은 여기에 더하면 적고 읽고, 화면은 그 종류를 어떻게 되살릴지 정해야 타입 검사가 지난다
import { fileTabPath } from './fileTab'

export type ScreenTabKind = 'terminal' | 'edit' | 'monitoring' | 'containers' | 'file'

/** 되살리지 않는 탭(개요, 아직 없는 기능)은 undefined */
export function screenTabKind(id: string): ScreenTabKind | undefined {
  if (id === 'edit' || id === 'monitoring' || id === 'containers') return id
  if (/^terminal-[1-9]\d{0,5}$/.test(id)) return 'terminal'
  return fileTabPath(id) === undefined ? undefined : 'file'
}
