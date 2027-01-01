// 설정 화면의 항목 목록. 화면, 찾기, "바꾼 값" 표시를 모두 여기서 만든다. 새 설정은 한 줄 더한다
import type { AppInfo, DataUsage, Server, Settings, SshKey } from '../../../../shared/models'
import type { Features } from '../../../../shared/config/features'
import { SETTING_RANGES, UPDATE_CHECK_HOURS } from '../../../../shared/config/settings'
import { keyText, osText, thisComputer } from '../../lib/osText'

export const NOT_YET = '아직 할 수 없어요'

export const SECTIONS = [
  { id: 'general', label: '일반', description: '화면, 시작, 업데이트' },
  { id: 'servers', label: '서버 & 연결', description: '키, 호스트 키, 연결 시간' },
  { id: 'terminal', label: '터미널', description: '글자 크기, tmux와 세션' },
  { id: 'files', label: '파일', description: '트리, 에디터, 전송' },
  { id: 'monitoring', label: '모니터링', description: '읽는 간격, 기록, 확인할 것' },
  { id: 'containers', label: '컨테이너', description: '갱신' },
  { id: 'confirm', label: '확인 창', description: '실행 전에 한 번 더 묻는 창' },
  { id: 'data', label: '데이터 & 보안', description: '보관 기간과 저장한 비밀값' },
  { id: 'about', label: '정보', description: '버전과 라이선스' }
] as const

export type SectionId = (typeof SECTIONS)[number]['id']

type Group = Exclude<keyof Settings, 'version'>

/** 설정에서의 위치. 'servers.checkTimeoutSec' */
export type SettingKey = { [G in Group]: `${G}.${keyof Settings[G] & string}` }[Group]

/** 글을 만드는 데 쓰는 지금 값 */
export interface Context {
  settings: Settings
  servers: Server[]
  keys: SshKey[]
  usage: DataUsage | null
  app: AppInfo | null
}

type Text = string | ((context: Context) => string)

export type Control =
  | { kind: 'theme'; key: SettingKey }
  /** unavailable: 아직 만들지 않았다. 저장한 값은 두고 꺼진 모양으로 보인다 */
  | { kind: 'switch'; key: SettingKey; unavailable?: string }
  /** unit은 칸 옆 글, baseUnit은 범위와 기본값에 쓰는 단위 */
  | { kind: 'number'; key: SettingKey; min: number; max: number; unit: string; baseUnit?: string }
  | { kind: 'select'; key: SettingKey; options: { value: string; label: string }[]; disabled?: boolean }
  | {
      kind: 'button'
      label: string
      /** 없으면 아직 만들지 않은 기능이라 꺼져 있다 */
      action?: 'clear-monitoring' | 'clear-secrets' | 'open-folder'
      variant?: 'secondary' | 'ghost' | 'danger-outline'
      /** 지울 것이 없을 때 */
      empty?: (context: Context) => boolean
    }
  /** 다운로드 폴더: 지금 값은 설명에, [바꾸기]는 main이 창을 띄운다. 되돌릴 수 있다 */
  | { kind: 'folder'; key: SettingKey }
  | { kind: 'always' }
  /** 줄 모양이 아닌 것 */
  | { kind: 'block'; block: 'keys' | 'version' }

export interface Item {
  id: string
  section: SectionId
  group: string
  name: Text
  description?: Text
  /** 묶음 맨 아래 글 */
  footer?: string
  /** 화면에는 없고 찾을 때만 보는 낱말 */
  words?: string
  control: Control
  /** 분류와 따로 기능이 필요한 설정(확인 창). 분류 전체의 것은 off.ts에 */
  needs?: keyof Features
  /** 아직 쓰는 곳이 없어 화면에도 찾기에도 보이지 않는다 */
  unbuilt?: boolean
}

const secrets = (usage: DataUsage | null): number =>
  usage ? usage.passwordCount + usage.passphraseCount + (usage.secretCopies ?? 0) : 0

const THEME_LABELS = ['다크', '라이트']

/** 개수가 0인 것은 적지 않는다. 하나도 없으면 빈 글 */
export const secretCounts = (usage: DataUsage | null, join: string): string =>
  [
    usage?.passwordCount ? `비밀번호 ${usage.passwordCount}개` : '',
    usage?.passphraseCount ? `키 암호 ${usage.passphraseCount}개` : '',
    usage?.secretCopies ? `옮겨 둔 파일 ${usage.secretCopies}개` : ''
  ]
    .filter(Boolean)
    .join(join)

const toggle = (key: SettingKey): Control => ({ kind: 'switch', key })

/** 범위는 저장할 때 검사하는 것과 같은 것 */
const count = (key: keyof typeof SETTING_RANGES & SettingKey, unit: string, baseUnit?: string): Control => {
  const [min, max] = SETTING_RANGES[key]
  return { kind: 'number', key, min, max, unit, baseUnit }
}

const item = (
  section: SectionId,
  group: string,
  id: string,
  name: Text,
  description: Text | undefined,
  control: Control,
  footer?: string
): Item => ({ section, group, id, name, description, control, footer })

const always: Control = { kind: 'always' }

const ALL_ITEMS: Item[] = [
  item('general', '화면', 'theme', '테마', '처음 켤 때 고른 테마예요. 언제든 바꿀 수 있어요', { kind: 'theme', key: 'general.theme' }),
  item('general', '화면', 'leftPanel', '왼쪽 서버 목록', `${keyText('toggleLeft')}로 접고 펼 수 있어요`, toggle('general.leftPanel')),
  item('general', '화면', 'rightPanel', '오른쪽 파일 패널', `${keyText('toggleRight')}로 접고 펼 수 있어요`, toggle('general.rightPanel')),
  item('general', '시작', 'restore', '앱을 다시 켜면 하던 화면 이어가기', '서버, 탭, 열어 둔 파일과 폴더가 돌아와요. 터미널은 [다시 연결]을 눌러 이어요', toggle('general.restoreSession')),
  item('general', '업데이트', 'updateCheck', '새 버전 확인', '아직 할 수 없어요. 업데이트 기능이 생기면 켤 수 있어요', {
    kind: 'select',
    key: 'general.updateCheckHours',
    // 업데이트 기능을 만들 때까지 꺼 둔다
    disabled: true,
    options: UPDATE_CHECK_HOURS.map((h) => ({ value: String(h), label: `켤 때 + ${h}시간마다` }))
  }),

  item('servers', '키 목록', 'keys', '키 목록', osText.keyListNote, { kind: 'block', block: 'keys' }),
  item('servers', '신뢰한 호스트 키', 'hostKeys', (c) => `${c.servers.filter((s) => s.hostKey).length}대`, '목록 보기는 아직 할 수 없어요. ~/.ssh/known_hosts는 읽기만 해요', { kind: 'button', label: '목록 보기' }),
  item('servers', '연결', 'checkTimeout', '연결 확인 시간 제한', '연결 확인 단계마다 기다리는 시간이에요', count('servers.checkTimeoutSec', '초')),
  item('servers', '연결', 'idleClose', '안 쓰는 연결 닫기', '파일·전송 연결을 쓰지 않으면 닫아요. 조회 연결은 앱이 켜진 동안 유지해요', count('servers.idleCloseMin', '분')),
  item('servers', '연결', 'retryMax', '응답 없는 서버 다시 확인', '1분부터 시작해서 점점 늘려요. 이 시간보다 길어지지 않아요', count('servers.retryMaxMin', '분까지', '분')),

  item('servers', '연결', 'keepalive', '연결 신호 간격', '연결돼 있는 서버에 이 간격으로 신호를 보내요. 끊긴 것은 간격의 세 배쯤 뒤에 알아요. 바꾸면 다음에 연결할 때부터 써요', count('servers.keepaliveSec', '초')),

  item('terminal', '화면', 'fontSize', '글자 크기', `터미널에서 ${keyText('fontBigger')} / ${keyText('fontSmaller')}로도 바꿀 수 있어요. 모든 터미널 탭에 같이 적용되고, ${keyText('fontReset')}을 누르면 기본값으로 돌아가요`, count('terminal.fontSizePx', 'px')),
  { ...item('terminal', 'tmux', 'useTmux', '터미널을 tmux로 열기', '끊겨도 다시 연결하면 이전 화면과 기록을 그대로 보여줘요. 앱 전용 설정과 소켓(-L infradesk)을 써서 원래 쓰던 tmux는 건드리지 않아요', toggle('terminal.useTmux')), needs: 'tmux' },
  { ...item('terminal', 'tmux', 'cleanup', '남은 세션 정리', '이 시간 넘게 조용한 셸은 서버에 연결할 때 끝내요. 돌고 있는 것은 알려만 줘요', count('terminal.cleanupHours', '시간')), needs: 'tmux' },
  { ...item('terminal', 'tmux', 'suggestTmux', 'tmux가 없을 때 설치 권하기', '일반 셸로 열고 위에 [tmux 설치]를 보여줘요', toggle('terminal.suggestTmux')), needs: 'tmuxInstall' },

  item('files', '트리', 'showHidden', '숨김 파일 보이기', '.으로 시작하는 파일과 폴더', toggle('files.showHidden')),
  { ...item('files', '에디터', 'editMax', '편집할 수 있는 크기', '넘으면 앞뒤 일부만 읽기 전용으로 보여줘요', count('files.editMaxMB', 'MB')), needs: 'editor' },
  { ...item('files', '전송', 'downloadDir', '다운로드 폴더', (c) => c.settings.files.downloadDir, { kind: 'folder', key: 'files.downloadDir' }), needs: 'transfer' },
  // 표시는 macOS의 것이라 맥에서만 보이고 찾아진다
  ...(window.api.os === 'mac'
    ? [{ ...item('files', '전송', 'markDownloads', '"인터넷에서 받음" 표시', '받은 앱이나 스크립트를 열 때 macOS가 확인해요', toggle('files.markDownloads')), needs: 'transfer' as const, words: 'quarantine' }]
    : []),
  { ...item('files', '전송', 'sameName', '같은 이름이 있을 때', '업로드·다운로드·붙여넣기에서 같은 이름을 만나면', {
    kind: 'select',
    key: 'files.onSameName',
    options: [
      { value: 'ask', label: '매번 묻기' },
      { value: 'overwrite', label: '덮어쓰기' },
      { value: 'skip', label: '건너뛰기' },
      { value: 'rename', label: '번호 붙이기' }
    ]
  }), needs: 'transfer' },

  item('monitoring', '읽는 간격', 'normalInterval', '일반', '앱이 켜져 있는 동안 모든 서버를 이 간격으로 읽고 기록해요', count('monitoring.normalMin', '분')),
  item('monitoring', '읽는 간격', 'watchingInterval', '개요·모니터링 탭', '화면에만 보여주고, 기록은 평소 간격으로 남겨요', count('monitoring.watchingSec', '초')),
  item('monitoring', '기록', 'keepDays', '보관 기간', `${thisComputer}에 저장해요. 지나면 오래된 것부터 지워요`, count('monitoring.keepDays', '일')),
  item('monitoring', '기록', 'clearMonitoring', '기록 지우기', (c) => (c.usage ? `지금까지 쌓인 모니터링 기록 ${Math.ceil(c.usage.monitoringBytes / 1024 ** 2)} MB` : '지금까지 쌓인 모니터링 기록'), {
    kind: 'button',
    label: '지우기',
    action: 'clear-monitoring',
    empty: (c) => !c.usage?.monitoringBytes
  }),
  item('monitoring', '확인할 것', 'cpuCheck', 'CPU', '5분 평균이 이 이상이면 개요에 보여줘요', count('monitoring.cpuCheckPercent', '%')),
  item('monitoring', '확인할 것', 'memoryCheck', '메모리', '5분 평균이 이 이상이면 개요에 보여줘요', count('monitoring.memoryCheckPercent', '%')),
  item('monitoring', '확인할 것', 'diskCheck', '디스크', '이 이상 차면 개요에 보여줘요', count('monitoring.diskCheckPercent', '%')),

  item('containers', '목록', 'refresh', '탭을 보고 있을 때 갱신', (c) => `개요의 요약은 평소 간격(${c.settings.monitoring.normalMin}분)으로 갱신해요`, count('containers.refreshSec', '초')),
  { ...item('containers', '로그', 'logLines', '처음 불러올 줄 수', '로그 패널을 열 때 마지막 몇 줄을 가져올지', count('containers.logLines', '줄')), unbuilt: true },
  { ...item('containers', '환경변수', 'maskEnv', '값 가리기', 'TOKEN, KEY, SECRET, PASSWORD, URL이 들어간 이름은 이 설정과 관계없이 항상 가려요', toggle('containers.maskEnv')), unbuilt: true },

  { ...item('confirm', '끌 수 있는 확인', 'closeTerminal', '터미널 탭 닫기', '돌던 명령도 함께 끝나요', toggle('confirm.closeTerminal')), needs: 'terminal' },
  { ...item('confirm', '끌 수 있는 확인', 'closeUnsaved', '저장 안 한 탭 닫기', '고친 내용이 사라져요', toggle('confirm.closeUnsaved')), needs: 'editorSave' },
  { ...item('confirm', '끌 수 있는 확인', 'stopContainer', '컨테이너 정지·재시작', undefined, toggle('confirm.stopContainer')), needs: 'containers', unbuilt: true },
  { ...item('confirm', '끌 수 있는 확인', 'compose', 'compose 재배포', undefined, toggle('confirm.composeRedeploy')), needs: 'containers', unbuilt: true },
  item('confirm', '항상 묻는 확인', 'alwaysDelete', '파일 삭제', '서버에는 휴지통이 없어요', always),
  item('confirm', '항상 묻는 확인', 'alwaysHostKey', '호스트 키가 바뀐 서버 접속', '가로채기일 수 있어요', always),
  item('confirm', '항상 묻는 확인', 'alwaysSudo', '관리자 권한(sudo)으로 저장', undefined, always),
  item('confirm', '항상 묻는 확인', 'alwaysOverwrite', '서버에서 바뀐 파일 덮어쓰기', undefined, always, '되돌릴 수 없거나 보안에 관련된 확인은 끌 수 없어요'),

  item('data', '기록', 'keepLog', '명령 기록·앱 로그 보관', '앱이 서버에서 실행한 명령과 앱 로그예요. 지나면 지워요', count('data.keepLogDays', '일')),
  item('data', '기록', 'commandLog', '명령 기록 보기', (c) => `최근 ${c.settings.data.keepLogDays}일 · ${(c.usage?.commandCount ?? 0).toLocaleString('ko-KR')}건`, { kind: 'button', label: '열기' }),
  item('data', '저장한 비밀값', 'secrets', osText.savedSecrets, (c) =>
    c.usage?.secretsUnknown
      ? 'secrets.json을 읽을 수 없어서 지금은 알 수 없어요'
      : secrets(c.usage) > 0
        ? `${secretCounts(c.usage, ', ')}. 지우면 다음 접속 때 다시 물어요`
        : '저장한 항목이 없어요', {
    kind: 'button',
    label: '모두 지우기',
    action: 'clear-secrets',
    variant: 'danger-outline',
    empty: (c) => secrets(c.usage) === 0
  }),
  item('data', '데이터 폴더', 'dataDir', '서버 목록, 그룹, 키 목록, 설정', '기록처럼 자동으로 지우지 않아요', { kind: 'button', label: '폴더 열기', action: 'open-folder' }),

  item('about', '', 'version', (c) => `InfraDesk ${c.app?.version ?? ''}`, '새 버전 확인은 아직 할 수 없어요', { kind: 'block', block: 'version' }),
  item('about', '더 보기', 'github', 'GitHub', '소스 코드와 지난 버전', { kind: 'button', label: '열기', variant: 'ghost' }),
  item('about', '더 보기', 'licenses', '오픈소스 라이선스', undefined, { kind: 'button', label: '보기', variant: 'ghost' })
]

export const ITEMS: Item[] = ALL_ITEMS.filter((item) => !item.unbuilt)

export const text = (value: Text | undefined, context: Context): string =>
  typeof value === 'function' ? value(context) : (value ?? '')

/** 고를 수 있는 값의 이름. 키 목록은 키 이름 */
function choices(item: Item, context: Context): string[] {
  if (item.control.kind === 'theme') return THEME_LABELS
  if (item.control.kind === 'select') return item.control.options.map((option) => option.label)
  if (item.control.kind === 'block' && item.control.block === 'keys') return context.keys.map((key) => key.name)
  return []
}

const MODIFIERS: Record<string, string> = { '⌘': 'ctrl+', '⌥': 'alt+', '⇧': 'shift+' }

/** 띄어쓰기와 대소문자를 없애고, 단축키는 `⌥⌘B`와 `Ctrl+Alt+B`가 같은 글이 되게 */
const squash = (value: string): string =>
  value
    .replace(/\s+/g, '')
    .toLowerCase()
    .replace(/[⌘⌥⇧]/g, (mark) => MODIFIERS[mark]!)
    .replace(/(?:(?:ctrl|alt|shift)\+)+/g, (run) => `${run.split('+').filter(Boolean).sort().join('+')}+`)

/** 이름, 설명, 묶음, 분류, 선택지와 키 이름에서 띄어쓰기를 무시하고 찾는다 */
export function search(query: string, context: Context): Item[] {
  const needle = squash(query)
  return ITEMS.filter((it) => {
    const section = SECTIONS.find((s) => s.id === it.section)?.label ?? ''
    return [text(it.name, context), text(it.description, context), it.group, section, it.words ?? '', ...choices(it, context)].some(
      (value) => squash(value).includes(needle)
    )
  })
}
