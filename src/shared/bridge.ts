// preload가 화면에 여는 것. Node나 브라우저 API를 쓰지 않는다
import type { DataUsage, Problem } from './models/app'
import type { KeyInput, KeyInspection, SshKey } from './models/keys'
import type { DeepPartial, Result, Unsubscribe } from './models/result'
import type { Server, ServerDraft, ServerGroup } from './models/server'
import type { Settings } from './models/settings'
import type { MenuCommand } from './menu'
import type { Os } from './os'

export type ThemeName = 'dark' | 'light'

export const IPC = {
  setTheme: 'theme:set',
  initialTheme: 'theme:initial',
  copyText: 'clipboard:write-text',
  menuCommand: 'menu:command'
} as const

/** 화면이 부르고 main이 답하는 것. 여기 있는 채널만 열려 있다 */
export const INVOKE = {
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsImportLegacy: 'settings:import-legacy',
  serversList: 'servers:list',
  serversSave: 'servers:save',
  serversMove: 'servers:move',
  serversRemove: 'servers:remove',
  groupsList: 'groups:list',
  groupsCreate: 'groups:create',
  groupsRename: 'groups:rename',
  groupsRemove: 'groups:remove',
  groupsSetCollapsed: 'groups:set-collapsed',
  keysList: 'keys:list',
  keysInspect: 'keys:inspect',
  keysAdd: 'keys:add',
  keysPickFile: 'keys:pick-file',
  dataUsage: 'data:usage',
  dataClearSecrets: 'data:clear-secrets',
  dataOpenFolder: 'data:open-folder',
  problemsTake: 'problems:take'
} as const

export type InvokeChannel = (typeof INVOKE)[keyof typeof INVOKE]

/** main이 화면에 알리는 것 */
export const EVENTS = {
  dataChanged: 'data:changed',
  settingsChanged: 'settings:changed',
  problemsChanged: 'problems:changed'
} as const

/** main의 저장소를 읽고 바꾼다. 비밀값을 돌려주는 함수는 없다 */
export interface DataBridge {
  settings: {
    get(): Promise<Settings>
    update(patch: DeepPartial<Settings>): Promise<Settings>
    /** 화면(localStorage)에 있던 설정 글을 처음 한 번 옮긴다. 화면이 치워도 되면 true */
    importLegacy(text: string): Promise<boolean>
    onChanged(cb: (settings: Settings) => void): Unsubscribe
  }
  servers: {
    list(): Promise<Server[]>
    save(draft: ServerDraft): Promise<Result<Server>>
    move(id: string, groupId: string, order: number): Promise<Result<void>>
    remove(id: string): Promise<Result<void>>
  }
  groups: {
    list(): Promise<ServerGroup[]>
    create(name: string): Promise<Result<ServerGroup>>
    rename(id: string, name: string): Promise<Result<void>>
    remove(id: string): Promise<Result<void>>
    setCollapsed(id: string, collapsed: boolean): Promise<Result<void>>
  }
  keys: {
    list(): Promise<SshKey[]>
    inspect(path: string): Promise<Result<KeyInspection>>
    add(input: KeyInput): Promise<Result<SshKey>>
    pickFile(): Promise<string | null>
  }
  data: {
    usage(): Promise<DataUsage>
    clearSecrets(): Promise<Result<void>>
    /** 데이터 폴더만 연다. 경로를 받지 않는다 */
    openFolder(): Promise<Result<void>>
  }
  problems: {
    /** 쌓인 것을 가져가고 비운다 */
    take(): Promise<Problem[]>
    onChanged(cb: () => void): Unsubscribe
  }
  /** 서버·그룹·키 목록이 바뀌면 */
  onDataChanged(cb: () => void): Unsubscribe
}

/** 클립보드로 보낼 수 있는 글자 수 */
export const COPY_MAX_LENGTH = 4096

export interface PreloadBridge {
  store: DataBridge
  /** 화면 글을 고를 때 */
  os: Os
  /** 시험용 암호화로 켰다. 화면에 계속 표시한다 */
  testData: boolean
  /** 창을 열 때의 테마. 화면이 설정을 읽기 전에 쓴다 */
  initialTheme: ThemeName
  /** 창 버튼과 창 바탕을 앱 테마에 맞춘다. remember면 다음에 켤 때의 첫 테마로 기억한다 */
  setTheme(theme: ThemeName, remember: boolean): void
  /** 주소처럼 짧은 글을 클립보드에 넣는다. 비밀값은 보내지 않는다 */
  copyText(text: string): void
  onMenuCommand(cb: (command: MenuCommand) => void): () => void
}
