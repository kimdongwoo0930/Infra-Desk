// 재배포·띄우기 확인 창의 체크 둘
import type { ComposeService } from '../models/containers'

export interface UpOptions {
  /** [새 이미지 받기] */
  pull: boolean
  /** [이미지 새로 빌드] */
  build: boolean
}

export const NO_OPTIONS: UpOptions = { pull: false, build: false }

/** `up -d` 뒤에 붙는 말. 보내는 글과 화면·기록의 한 줄이 같이 쓴다 */
export const upFlags = ({ pull, build }: UpOptions): string => `${pull ? ' --pull always' : ''}${build ? ' --build' : ''}`

/** 체크하면 그대로인 서비스도 새 이미지가 있으면 다시 만든다. 빌드는 Dockerfile로 만드는 것만 */
export function withOptions(services: readonly ComposeService[], builds: readonly string[], { pull, build }: UpOptions): ComposeService[] {
  return services.map((one) => (one.action === 'same' && (pull || (build && builds.includes(one.name))) ? { ...one, action: 'newer' as const } : one))
}
