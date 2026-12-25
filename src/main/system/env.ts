// 개발 때만 바꿀 수 있는 것들. 패키징한 앱은 환경변수를 보지 않는다
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'

/** `npm run dev:mock`: 화면이 예시 데이터를 쓴다 */
export const MOCK = import.meta.env.DEV && import.meta.env.MODE === 'mock'

// 값이 잘못됐는데 모르고 평소 폴더를 쓰지 않게, 절대 경로가 아니면 켜지 않는다
function override(name: string): string | undefined {
  const value = app.isPackaged ? undefined : process.env[name]
  if (value === undefined) return undefined
  if (isAbsolute(value)) return value
  console.error(`${name}은 절대 경로여야 해요: "${value}"`)
  process.exit(1)
}

const dataDirOverride = override('INFRADESK_DATA_DIR')

// 예전 Swing 앱의 "InfraDesk" 폴더와 겹치지 않는 이름. 예시 데이터는 폴더도 따로 쓴다
export const normalDataDir = (): string => join(app.getPath('appData'), 'InfraDesk-App')

export const userDataDir = (): string =>
  dataDirOverride ?? (MOCK ? join(app.getPath('appData'), 'InfraDesk-App-mock') : normalDataDir())

/** 시험용으로 켰으면 사용자의 키체인에 항목을 만들지 않는다. 배포한 앱에서는 켜지지 않는다 */
export const useTestCipher = (): boolean => !app.isPackaged && dataDirOverride !== undefined

const homeOverride = override('INFRADESK_HOME_DIR')

/** `~`를 푸는 곳은 모두 이 함수를 지난다 */
export const homeDir = (): string => homeOverride ?? app.getPath('home')
