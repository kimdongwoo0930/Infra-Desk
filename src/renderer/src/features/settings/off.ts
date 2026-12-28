// 아직 없는 기능의 설정은 끈다. 기능을 만들어 features를 켜면 저절로 풀린다
import type { Features } from '../../../../shared/config/features'

/** 분류 전체가 그 기능의 것 */
const SECTION_NEEDS: Partial<Record<string, keyof Features>> = {
  terminal: 'terminal',
  files: 'files',
  monitoring: 'metrics',
  containers: 'containers'
}

/** "○○ 생기면"에 쓰는 말과 조사 */
const FEATURE_NAMES: Partial<Record<keyof Features, [name: string, particle: string]>> = {
  terminal: ['터미널', '이'],
  tmux: ['tmux 지원', '이'],
  tmuxInstall: ['tmux 설치', '가'],
  files: ['파일 보기', '가'],
  editor: ['에디터', '가'],
  editorSave: ['에디터의 저장', '이'],
  transfer: ['업로드·다운로드', '가'],
  metrics: ['모니터링', '이'],
  containers: ['컨테이너', '가']
}

export interface Needing {
  section: string
  /** 분류와 따로 기능이 필요한 설정(확인 창) */
  needs?: keyof Features
}

const needOf = ({ section, needs }: Needing): keyof Features | undefined => needs ?? SECTION_NEEDS[section]

export function isOff(item: Needing, features: Features): boolean {
  const need = needOf(item)
  return need !== undefined && !features[need]
}

/** 모두 꺼진 분류·묶음에 적는 한 줄. 하나라도 쓸 수 있으면 undefined */
export function offNote(items: Needing[], features: Features): string | undefined {
  if (items.length === 0 || !items.every((item) => isOff(item, features))) return undefined
  const names = [...new Set(items.map((item) => FEATURE_NAMES[needOf(item)!]!))]
  return `아직 할 수 없어요. ${names.map(([name]) => name).join('·')}${names.at(-1)![1]} 생기면 쓸 수 있어요`
}
