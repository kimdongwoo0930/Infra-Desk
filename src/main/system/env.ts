// 개발 때만 바꿀 수 있는 것들. 패키징한 앱은 환경변수를 보지 않는다
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { DATA_FOLDERS, dataFolderName } from '../app/dataFolderCheck'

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

/** 진짜 데이터가 있는 폴더: 설치한 앱의 것과 개발 실행의 것. 시험용 암호화로는 둘 다 쓸 수 없다 */
export const realDataDirs = (): string[] => [DATA_FOLDERS.installed, DATA_FOLDERS.dev].map((name) => join(app.getPath('appData'), name))

export const userDataDir = (): string =>
  dataDirOverride ?? join(app.getPath('appData'), dataFolderName(app.isPackaged, MOCK))

/** 시험용으로 켰으면 사용자의 키체인에 항목을 만들지 않는다. 배포한 앱에서는 켜지지 않는다 */
export const useTestCipher = (): boolean => !app.isPackaged && dataDirOverride !== undefined

/**
 * 서버에서 부를 sudo. 시험용으로 켠 앱은 이 컴퓨터의 연습용 서버에 붙어서, 주어진 가짜가 아니면 없는 경로를 쓴다
 * (이 컴퓨터의 진짜 sudo가 불리지 않게). 배포한 앱에서는 늘 sudo다
 */
export const sudoProgram = (): string => (useTestCipher() ? (override('INFRADESK_SUDO') ?? '/nonexistent/infradesk-sudo') : 'sudo')

const homeOverride = override('INFRADESK_HOME_DIR')

/** `~`를 푸는 곳은 모두 이 함수를 지난다 */
export const homeDir = (): string => homeOverride ?? app.getPath('home')
