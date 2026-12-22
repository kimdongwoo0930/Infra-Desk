// 버전은 실제 값(package.json). 패치 노트와 새 버전 확인은 업데이트 기능을 만들 때까지 비워 둔다
import { version } from '../../../../package.json'
import type { AppInfo } from '../../../shared/models'

export const appInfo: AppInfo = { version, releaseNotes: [], lastCheckedAt: null }
