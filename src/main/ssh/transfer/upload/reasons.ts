// 올리지 못한 까닭의 말
import { computerName } from '../../../../shared/config/os'
import { SourceError, type SourceFailure } from '../../../localFiles/source'
import { platform } from '../../../system/platform'
import { UploadError, type UploadFailure } from './file'

export const reasons = (pc: string): Record<UploadFailure | `local-${SourceFailure}`, string> => ({
  permission: '권한이 없어서 올리지 못했어요',
  'folder-gone': '서버의 폴더가 없어졌어요',
  disconnected: '연결이 끊겨서 멈췄어요',
  cancelled: '취소했어요',
  shrunk: `올리는 동안 이 ${pc}의 파일이 짧아졌어요`,
  exposed: '서버가 임시 파일을 남도 읽게 만들어서 올리지 않았어요',
  exists: '그사이 같은 이름이 생겨서 올리지 않았어요',
  'not-file': '링크나 폴더라서 덮어쓰지 않았어요',
  unsafe: '서버에 같은 이름의 링크나 파일이 있어서 올리지 않았어요',
  'disk-full': '서버의 디스크가 꽉 찼어요',
  'not-writable': '쓸 수 없는 파일이라 덮어쓰지 않았어요',
  'admin-folder': '남이 바꿀 수 있는 폴더라서 관리자 권한으로 하지 않았어요',
  protected: '서버가 켜지지 않거나 다시 들어갈 수 없게 될 수 있어서 앱에서는 덮어쓰지 않아요',
  changed: '그사이 파일이 바뀌어서 덮어쓰지 않았어요',
  folder: '서버의 임시 폴더가 바뀌어서 덮어쓰지 않았어요',
  busy: '앞의 덮어쓰기가 서버에서 아직 끝나지 않았어요',
  'no-shell': '이 서버에서는 덮어쓸 수 없어요',
  'server-changed': '서버 정보가 바뀌었어요',
  failed: '올리지 못했어요',
  'local-gone': `이 ${pc}에서 없어졌어요`,
  'local-denied': `이 ${pc}의 파일을 읽을 권한이 없어요`,
  'local-not-file': '올릴 수 없는 종류의 파일이에요',
  'local-unsafe': '고른 폴더 밖을 가리키는 링크가 있어서 올리지 않았어요',
  'local-failed': `이 ${pc}의 파일을 읽지 못했어요`
})

/** 여러 파일의 줄은 '…개를 올리지 못했어요' 뒤에 까닭만 붙인다. 파일 하나짜리 줄의 말이 그것을 되풀이하는 것만 */
const short: Partial<Record<keyof ReturnType<typeof reasons>, string>> = {
  permission: '권한이 없어요',
  exposed: '서버가 임시 파일을 남도 읽게 만들었어요',
  exists: '그사이 같은 이름이 생겼어요',
  unsafe: '서버에 같은 이름의 링크나 파일이 있어요',
  failed: '',
  'local-unsafe': '고른 폴더 밖을 가리키는 링크가 있어요'
}

export const failedMany = (count: number, reason: string): string => {
  const all = reasons(computerName(platform().os))
  const kind = (Object.keys(short) as (keyof typeof short)[]).find((one) => all[one] === reason)
  return [`파일 ${count}개를 올리지 못했어요`, kind === undefined ? reason : short[kind]].filter(Boolean).join('. ')
}

export const reasonOf = (error: unknown): string => {
  const REASONS = reasons(computerName(platform().os))
  if (error instanceof UploadError && error.folder !== undefined) return `남이 바꿀 수 있는 폴더(${error.folder})가 있어서 관리자 권한으로 하지 않았어요`
  if (error instanceof UploadError) return error.said ?? REASONS[error.kind]
  if (error instanceof SourceError) return REASONS[`local-${error.kind}`]
  return REASONS.failed
}
