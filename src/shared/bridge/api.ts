import type { UpOptions } from '../rules/upOptions'
import type { BoardPlaces, ChangeResult, ComposeCheck, ComposeRun, ComposeStarted, PullRun, PullStarted, Resumed, ContainerChange, ContainersView, ContainersWatchKind, EnvCleared, EnvOpened, LogBatch, LogOpened, ReviveList, ImageList, RunOpened, RunResult, RunSpec, SecretsAsk, SecretsOpened } from '../models/containers'
import type { ScreenBridge } from './bridge'
import type { TransferBridge } from '../models/transfer'
import type {
  AppInfo,
  ConnectionCheck,
  DataUsage,
  DeepPartial,
  FileList,
  OpenedFile,
  SudoAsks,
  SaveOutcome,
  FileState,
  PasteLook,
  PasteMode,
  Removed,
  RemoveCount,
  RemoveLook,
  Renamed,
  KeyInput,
  KeyInspection,
  KeyRemoveResult,
  Problem,
  Result,
  Server,
  ServerDraft,
  ServerGroup,
  ServerInfo,
  HistoryRange,
  MonitoringHistory,
  ServerOverview,
  HomeCard,
  ServerRemoved,
  ServerStatus,
  ServerSummary,
  Settings,
  SshConfigList,
  SshKey,
  TailscaleList,
  TailscaleOpener,
  Unsubscribe,
  UpdateCheck
} from '../models'

// 화면이 부르는 함수. `watch` 계열은 화면이 보고 있는 동안만 켠다
export interface InfraDeskApi {
  screen: ScreenBridge
  servers: {
    list(): Promise<Server[]>
    /** 서버·그룹·키 목록이 바뀌면 부른다. 받은 쪽이 list를 다시 읽는다 */
    changed(cb: () => void): Unsubscribe
    statuses(cb: (all: Record<string, ServerStatus>) => void): Unsubscribe
    /** 연결할 때 읽은 OS, 아키텍처, hostname, 켜진 시각 */
    infos(cb: (all: Record<string, ServerInfo>) => void): Unsubscribe
    /** checkId 없이 부르면 "확인 없이 저장". 통과한 확인의 id를 주면 호스트 키까지 저장한다 */
    save(draft: ServerDraft, checkId?: string): Promise<Result<Server>>
    /** 편집한 서버를 저장한다. draft.password는 새로 적었을 때만. checkId는 startEdit의 것 */
    update(serverId: string, draft: ServerDraft, checkId?: string): Promise<Result<Server>>
    move(id: string, groupId: string, order: number): Promise<Result<void>>
    remove(id: string): Promise<Result<ServerRemoved | void>> // 앱 목록에서만
    recheck(id: string): Promise<void>
  }
  groups: {
    list(): Promise<ServerGroup[]>
    create(name: string): Promise<Result<ServerGroup>>
    rename(id: string, name: string): Promise<Result<void>>
    remove(id: string): Promise<Result<void>> // 서버는 기본 그룹으로
    /** 왼쪽 목록에서 접어 두기 */
    setCollapsed(id: string, collapsed: boolean): Promise<Result<void>>
  }
  keys: {
    list(): Promise<SshKey[]>
    inspect(path: string): Promise<Result<KeyInspection>> // 형식, 권한, 암호, 위치 검사
    add(input: KeyInput): Promise<Result<SshKey>>
    /** 푸는 중인 키 추가를 그만둔다 */
    cancelAdd(): Promise<void>
    /** 파일 고르는 창. 취소하면 null */
    pickFile(): Promise<string | null>
    rename(keyId: string, name: string): Promise<Result<SshKey>>
    /** 목록에서만 뺀다. 키 파일은 그대로. 쓰는 서버가 있으면 거절한다 */
    remove(keyId: string): Promise<KeyRemoveResult>
  }
  check: {
    /** 추가 중인 서버. 값은 checkId */
    start(draft: ServerDraft): Promise<Result<string>>
    /** 저장한 서버. 주소와 로그인 방식은 main의 것을 쓴다. askPassword면 저장한 비밀번호를 쓰지 않고 묻는다 */
    startSaved(serverId: string, askPassword?: boolean): Promise<Result<string>>
    /** 편집 중인 값으로 확인한다. 지금의 연결과 상태는 그대로 둔다 */
    startEdit(serverId: string, draft: ServerDraft): Promise<Result<string>>
    watch(checkId: string, cb: (c: ConnectionCheck) => void): Unsubscribe
    trustHostKey(checkId: string): Promise<void>
    /** needs-secret의 답 */
    answer(checkId: string, value: string, remember: boolean): Promise<void>
    /** Tailscale의 브라우저 확인 주소를 연다. 주소는 main이 갖고 있다 */
    openLogin(checkId: string): Promise<void>
    /** 바뀐 키를 신뢰하고 다시 확인한다. 값은 새 checkId */
    trustChangedKey(checkId: string, fingerprint: string): Promise<Result<string>>
    cancel(checkId: string): Promise<void>
  }
  importFrom: {
    sshConfig(): Promise<Result<SshConfigList>>
    tailscale(): Promise<TailscaleList>
    /** 이 컴퓨터의 Tailscale이 켜지거나 꺼지면 */
    tailscaleChanged(cb: () => void): Unsubscribe
    tailscaleOpener(): Promise<TailscaleOpener>
    openTailscale(): Promise<Result<void>>
  }
  overview: {
    watch(serverId: string, cb: (o: ServerOverview) => void): Unsubscribe
    /** 연결된 서버의 요약. 개요와 같은 값에서 나온다 */
    summaries(cb: (all: Record<string, ServerSummary>) => void): Unsubscribe
    /** 홈의 카드를 보는 동안만. 읽어 둔 것을 받은 뒤 바뀔 때마다 */
    cards(cb: (all: Record<string, HomeCard>) => void): Unsubscribe
    /** 열린 포트의 [이름 보기]. 묻지 않고 할 수 있으면 하고 'done', 비밀번호를 받아야 하면 'password' */
    portNames(serverId: string): Promise<Result<'done' | 'password'>>
    portUnlock(serverId: string, password: string): Promise<Result<true>>
    portCancel(serverId: string): Promise<void>
  }
  monitoring: {
    /** 모니터링 탭이 보는 동안의 지금 값 */
    watch(serverId: string, cb: (o: ServerOverview) => void): Unsubscribe
    /** 기록. 1h는 적은 그대로, 24h는 5분, 7d는 1시간 평균 */
    history(serverId: string, range: HistoryRange): Promise<MonitoringHistory>
  }
  containers: {
    /** 컨테이너 탭('tab')이나 개요의 카드('summary')가 보는 동안. 읽어 둔 것을 받은 뒤 바뀔 때마다 */
    watch(serverId: string, kind: ContainersWatchKind, cb: (view: ContainersView) => void): Unsubscribe
    refresh(serverId: string): Promise<void>
    unlock(serverId: string, password: string): Promise<Result<ContainersView>>
    cancel(serverId: string): Promise<void>
    /** 컨테이너의 로그. 창마다 하나라 앞의 것은 닫힌다. follow면 닫거나 끝날 때까지 흐른다 */
    logs(serverId: string, containerId: string, options: { follow: boolean; since?: string }, on: (batch: LogBatch) => void): { opened: Promise<LogOpened>; close(): void }
    /** 받는 폴더에 저장하고 파일 이름을 돌려준다 */
    saveLog(serverId: string, containerId: string, text: string): Promise<Result<string>>
    /** main이 환경변수의 값을 지웠다 */
    onEnvCleared(cb: (cleared: EnvCleared) => void): Unsubscribe
    openEnv(serverId: string, containerId: string): Promise<EnvOpened>
    revealEnv(serverId: string, containerId: string, at: number): Promise<string | undefined>
    closeEnv(): Promise<void>
    /** 잠긴 값을 보기 전에 무엇을 물을지. openEnv로 연 컨테이너만 */
    askSecrets(serverId: string, containerId: string): Promise<SecretsAsk>
    /** 확인하고 잠긴 줄을 연다. 값은 revealEnv로 하나씩. password는 main이 sudo에만 주고 기억하지 않는다 */
    unlockSecrets(serverId: string, containerId: string, password?: string): Promise<SecretsOpened>
    cancelSecrets(): Promise<void>
    /** 시작·정지·재시작. 끝나고 다시 읽은 뒤에 돌아온다. password면 비밀번호를 받은 뒤 다시 */
    change(serverId: string, containerId: string, change: ContainerChange): Promise<ChangeResult>
    /** 멈춘 컨테이너를 삭제한다. 볼륨과 이미지는 남는다 */
    remove(serverId: string, containerId: string): Promise<ChangeResult>
    composeCheck(serverId: string, project: string): Promise<ComposeCheck>
    /** [다시 켜기]의 줄(번호)을 띄우기 전의 확인. 이어서 composeStart */
    composeCheckFile(serverId: string, at: number): Promise<ComposeCheck>
    /** 파일 트리에서 고른 compose 파일 */
    composeCheckPath(serverId: string, path: string): Promise<ComposeCheck>
    /** 지금 아는 목록. 서버를 찾지 않는다 */
    reviveList(serverId: string): Promise<ReviveList>
    /** 서버에서 compose 파일을 찾고 돌려준다 */
    reviveFind(serverId: string): Promise<ReviveList>
    /** 목록에서 삭제. 기록만 지운다. service를 주면 지운 컨테이너의 줄 */
    reviveForget(serverId: string, at: number, service?: string): Promise<void>
    /** 판에서 옮긴 자리. null로 적으면 자동 배치로 */
    boardPlaces(serverId: string): Promise<BoardPlaces>
    saveBoardPlaces(serverId: string, places: BoardPlaces | null): Promise<void>
    /** options는 확인 창의 체크 둘 */
    composeStart(serverId: string, project: string, ticket: string, options: UpOptions): Promise<ComposeStarted>
    /** 끊긴 재배포의 [결과 보기] */
    composeResume(serverId: string, project: string): Promise<Resumed>
    /** [다시 켜기]의 이미지 줄이나 지운 컨테이너의 번호의 이미지를 받는다 */
    pullStart(serverId: string, at: number): Promise<PullStarted>
    /** 앱이 켜진 동안의 받기. 돌아오면 이어서 보이게 */
    pullList(serverId: string): Promise<PullRun[]>
    pullResume(serverId: string, image: string): Promise<Resumed>
    onPull(cb: (serverId: string, run: PullRun) => void): Unsubscribe
    composeRun(serverId: string, project: string): Promise<ComposeRun | undefined>
    composeDismiss(serverId: string, project: string): Promise<void>
    /** 도는 재배포가 바뀔 때마다 */
    onCompose(cb: (serverId: string, run: ComposeRun) => void): Unsubscribe
    /** 서버의 이미지. 읽는 중이면 같은 답을 받는다 */
    reviveImages(serverId: string): Promise<ImageList>
    /** [다시 켜기]·[띄우기]의 칸을 연다. at은 지운 컨테이너나 이미지 줄의 번호 */
    reviveForm(serverId: string, at: number, again?: boolean): Promise<RunOpened>
    /** 칸대로 띄운다. 환경변수의 값은 어디에도 남기지 않는다 */
    reviveRun(serverId: string, at: number, spec: RunSpec, again?: boolean): Promise<RunResult>
    /** 화면이 잠겼거나 잠든다. 칸에 적은 값을 지운다 */
    onLocked(cb: () => void): Unsubscribe
  }
  /** 다운로드. 모양은 models/transfer.ts */
  transfers: TransferBridge
  files: {
    /** 로그인 폴더 */
    home(serverId: string): Promise<Result<string>>
    list(serverId: string, path: string): Promise<Result<FileList>>
    /** path의 파일을 읽는다. 같은 파일을 읽던 것은 그만둔다 */
    read(serverId: string, path: string): Promise<Result<OpenedFile>>
    /**
     * 읽은 때의 번호(ticket)가 맞으면 text를 저장한다. 그사이 서버에서 바뀌었으면 저장하지 않고 다툼을 돌려준다.
     * path는 읽은 것 그대로여야 한다
     */
    save(serverId: string, path: string, ticket: number, text: string, asAdmin?: boolean): Promise<Result<SaveOutcome>>
    /** 관리자 권한으로 하려면 sudo 비밀번호를 받아야 하는지. path를 주면 그 파일의 저장을 확인했는지도 */
    sudoAsks(serverId: string, path?: string, folder?: boolean): Promise<Result<SudoAsks>>
    /** sudo 비밀번호가 지나는 길은 이것 하나다. 맞으면 main이 잠시 기억한다. 돌려받는 값에는 없다 */
    unlock(serverId: string, password: string): Promise<Result<true>>
    /** 확인하는 중에 창을 닫았다. 맞았어도 기억하지 않는다 */
    unlockCancel(serverId: string): Promise<void>
    /** 끝을 모르고 끝난 저장을 다시 본다. 서버의 내용이 새 내용과 같으면 saved, 아니거나 모르면 null */
    settle(serverId: string, path: string): Promise<SaveOutcome | null>
    /** 읽은 뒤에 서버에서 바뀌었는지 크기와 고친 때만 본다. 알 수 없으면 null */
    check(serverId: string, path: string): Promise<FileState | null>
    /** 읽는 중인 파일에서 지금까지 받은 양. 읽는 중이 아니면 null */
    progress(serverId: string, path: string): Promise<{ got: number; total: number } | null>
    /** 탭을 닫았다. 읽던 것을 그만두고 기억한 것을 버린다 */
    drop(serverId: string, path: string): Promise<void>
    /** folder에 새 파일이나 폴더를 만들고 그 경로를 돌려준다. 같은 이름이 있으면 만들지 않는다 */
    create(serverId: string, folder: string, name: string, kind: 'file' | 'dir', asAdmin?: boolean): Promise<Result<string>>
    /** 같은 폴더 안에서 이름만 바꾼다. 있는 이름을 덮지 않는다 */
    rename(serverId: string, path: string, name: string, asAdmin?: boolean): Promise<Result<Renamed>>
    /** 지우기 전에 본다. 지우는 길은 여기서 받은 번호뿐이다 */
    removeLook(serverId: string, paths: string[], asAdmin?: boolean): Promise<Result<RemoveLook>>
    removeCount(serverId: string, ticket: number): Promise<Result<RemoveCount>>
    /** 삭제 창을 닫았다. 번호를 버린다 */
    removeDrop(serverId: string): Promise<void>
    remove(serverId: string, ticket: number): Promise<Result<Removed>>
    /** 붙여넣기 전에 같은 이름이 있는지 본다 */
    pasteLook(serverId: string, sources: string[], folder: string, asAdmin?: boolean): Promise<Result<PasteLook[]>>
    /** name: 'rename'에서 사용자가 적은 이름. 없으면 번호를 붙인다 */
    paste(serverId: string, source: string, folder: string, mode: PasteMode, asAdmin?: boolean, name?: string): Promise<Result<string>>
    pasteCancel(serverId: string): Promise<void>
  }
  settings: {
    get(): Promise<Settings>
    update(patch: DeepPartial<Settings>): Promise<Settings>
    changed(cb: (s: Settings) => void): Unsubscribe
  }
  data: {
    usage(): Promise<DataUsage>
    clearMonitoring(): Promise<Result<void>>
    /** 키체인에 저장한 비밀번호와 키 암호를 지운다. 값을 돌려주는 함수는 없다 */
    clearSecrets(): Promise<Result<void>>
    /** 데이터 폴더를 Finder(탐색기)로 연다 */
    openFolder(): Promise<Result<void>>
  }
  app: {
    info(): Promise<AppInfo>
    checkUpdate(): Promise<Result<UpdateCheck>>
    /** 저장한 것을 읽거나 쓰지 못한 것. 쌓인 것부터 하나씩 부른다 */
    problems(cb: (problem: Problem) => void): Unsubscribe
  }
}
