// 개요 위쪽이 상태마다 무엇을 말하고 어떤 버튼을 두는지. 상자는 한 번에 하나이고 주 버튼은 하나다.
// 실패의 이유는 main이 준 글만 쓴다. React를 가져오지 않는다 (시험에서 바로 부른다)
import type { Server, ServerStatus } from '../../../../shared/models'
import { clock } from '../../lib/format'
import { changeGroups, type ReasonGroup } from '../check/text'
import { osTextFor } from '../../../../shared/config/os'

/** recheck: 묻지 않는 자동 연결 한 번. 나머지는 확인을 돌려 그 자리에서 묻는다 */
export type BoxActionId = 'recheck' | 'ask' | 'ask-password' | 'show-changed' | 'reset-auth'

export interface BoxAction {
  id: BoxActionId
  label: string
  primary?: boolean
  disabled?: boolean
}

export interface StatusBox {
  kind: ServerStatus['kind']
  title: string
  detail: string
  /** 설명 아래의 이유 묶음 */
  groups: ReasonGroup[]
  hints: string[]
  todo: string[]
  actions: BoxAction[]
}

const INPUT = {
  password: ['비밀번호를 넣어야 연결돼요', '버튼을 누르면 여기에서 비밀번호를 물어요', '비밀번호 입력'],
  passphrase: ['키 암호를 넣어야 연결돼요', '버튼을 누르면 여기에서 키 암호를 물어요', '키 암호 입력'],
  'browser-login': ['브라우저에서 로그인해야 연결돼요', '버튼을 누르면 여기에서 로그인 화면을 열 수 있어요', '브라우저에서 로그인'],
  agent: ['ssh-agent의 승인이 필요해요', '승인을 받지 못했어요. [다시 확인]을 누른 뒤 ssh-agent(1Password 등)의 승인 창에서 허용해 주세요', '다시 확인']
} as const

/** 저절로 하는 승인 요청을 다 쓴 것. 거절한 것과 다르다 */
const spent = ({ signs, minutes }: { signs: number; minutes: number }) =>
  [
    '승인 창이 거듭 뜨지 않게 멈췄어요',
    `저절로 연결할 때는 ${minutes}분에 ${signs}번까지만 승인을 요청해요. [다시 확인]을 누르면 바로 연결해요. 승인 창이 뜨면 허용해 주세요`,
    '다시 확인'
  ] as const

const box = (kind: ServerStatus['kind'], title: string, detail: string, actions: BoxAction[], more: Partial<StatusBox> = {}): StatusBox => ({
  kind,
  title,
  detail,
  actions,
  groups: [],
  hints: [],
  todo: [],
  ...more
})

/** 연결됨(말할 것이 없음), 확인 중(앞 상태를 보여줌), Tailscale 꺼짐(띠가 말함)은 상자가 없다 */
export function boxOf(
  server: Pick<Server, 'auth' | 'host'>,
  status: ServerStatus,
  text: Pick<ReturnType<typeof osTextFor>, 'secretsSilent' | 'secretsSilentHint'> = osTextFor('mac')
): StatusBox | null {
  switch (status.kind) {
    case 'unreachable':
      return box(
        status.kind,
        `${clock(status.since)}부터 응답이 없어요`,
        status.detail,
        [{ id: 'recheck', label: '지금 다시 확인', primary: true }],
        { hints: status.hints, todo: status.todo ?? [] }
      )
    case 'auth-failed': {
      const rejected = Boolean(status.passwordRejected) && server.auth.kind === 'password'
      return box(
        status.kind,
        '서버는 켜져 있는데 로그인하지 못했어요',
        status.detail,
        [
          // 서버 편집을 만들 때까지 꺼 둔다
          { id: 'reset-auth', label: '인증 재설정', disabled: true },
          ...(rejected ? [{ id: 'ask-password' as const, label: '비밀번호 다시 입력', primary: true }] : []),
          { id: 'recheck', label: '다시 확인', primary: !rejected }
        ],
        { hints: status.hints, todo: status.todo ?? [] }
      )
    }
    case 'input-needed': {
      // 저장한 비밀값을 읽지 못한 것의 글은 OS마다 다르다
      const [title, detail, label] =
        status.need === 'keychain' ? [text.secretsSilent, text.secretsSilentHint, '다시 확인'] : status.limit ? spent(status.limit) : INPUT[status.need]
      return box(status.kind, title, detail, [{ id: status.need === 'agent' || status.need === 'keychain' ? 'recheck' : 'ask', label, primary: true }])
    }
    case 'trust-needed':
      return box(status.kind, '지문을 확인해야 연결돼요', '확인하기 전에는 로그인하지 않아요', [{ id: 'ask', label: '지문 확인', primary: true }])
    case 'key-changed':
      // 전과 다른 키만 비교해 보고 신뢰할 수 있다. 나머지는 main이 아는 이유를 말한다
      if (status.reason !== 'changed-app' && status.reason !== 'changed-known') {
        return box(status.kind, status.detail, (status.todo ?? []).join(' '), [{ id: 'recheck', label: '다시 확인', primary: true }])
      }
      return box(
        status.kind,
        status.detail,
        '',
        [
          { id: 'recheck', label: '다시 확인' },
          { id: 'show-changed', label: '바뀐 키 보기', primary: true }
        ],
        { groups: changeGroups(server.host, true) }
      )
    case 'unknown':
      return box(status.kind, '아직 연결을 확인하지 않았어요', '주소, 포트, 지문, 로그인을 차례로 확인해요', [
        { id: 'ask', label: '연결 확인', primary: true }
      ])
    default:
      return null
  }
}
