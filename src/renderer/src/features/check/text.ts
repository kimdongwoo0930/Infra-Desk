// 연결 확인의 이름과 글. 서버 추가, 개요, 여러 대 확인이 같이 쓴다
import type { CheckStep, CheckStepId, ConnectionCheck } from '../../../../shared/models'
import { addressKind } from '../../../../shared/rules/serverRules'

export const STEP_NAMES: Record<CheckStepId, string> = {
  dns: '주소 찾기',
  port: '포트 연결',
  'host-key': '호스트 키',
  auth: '인증',
  facts: '서버 정보'
}

export const STEP_ORDER = Object.keys(STEP_NAMES) as CheckStepId[]

export const STATE_NAMES: Record<CheckStep['state'], string> = {
  waiting: '기다림',
  running: '진행 중',
  'needs-trust': '확인 필요',
  'needs-secret': '입력 필요',
  ok: '통과',
  failed: '실패',
  skipped: '건너뜀'
}

/** 실패한 단계를 쉬운 말로. 인증은 main이 찾은 원인이 제목이다. 인증 방식만 보고 짐작하지 않는다 */
export function failureText(step: CheckStep): { title: string; detail: string } {
  const detail = step.detail ?? ''
  if (step.changedKey) return { title: '전에 신뢰한 키와 다름', detail }
  if (step.id !== 'auth') return { title: `${STEP_NAMES[step.id]} 실패`, detail }
  // 키 파일을 읽지 못한 글은 뒤에 경로가 붙는다
  const [title = '', ...rest] = detail.split(' · ')
  return { title, detail: rest.join(' · ') }
}

/** 화면 읽기 프로그램에 알릴 지금 모습 */
export function announce(check: ConnectionCheck | null | undefined): string {
  if (!check) return ''
  if (check.result === 'ok') return ['연결 확인을 모두 통과했어요', ...check.steps.flatMap((s) => s.notes ?? [])].join(' · ')
  const at = check.steps.findIndex((s) => ['running', 'needs-trust', 'needs-secret', 'failed'].includes(s.state))
  const step = check.steps[at]
  if (!step) return ''
  const what = step.loginUrl ? (step.detail ?? '') : STATE_NAMES[step.state]
  const why = step.state === 'failed' || step.state === 'needs-secret' ? ` · ${step.detail ?? ''}` : ''
  return `${at + 1}단계 ${STEP_NAMES[step.id]} ${what}${why}`
}

/** 지문을 직접 볼 때 서버에서 여는 파일. 종류는 "ED25519", "ECDSA P-256", "RSA 3072" 모양 */
export const hostKeyFile = (type: string | undefined): string =>
  `/etc/ssh/ssh_host_${type?.startsWith('RSA') ? 'rsa' : type?.startsWith('ECDSA') ? 'ecdsa' : 'ed25519'}_key.pub`

/** 바뀐 지문 앞의 것을 무엇이라 부를지 */
export function trustedLabel({ blocked, changedKey }: CheckStep): string {
  if (blocked === 'changed-known') return 'known_hosts에 있던 키'
  return changedKey?.trusted.trustedAt ? '전에 신뢰한 키' : '앞에서 본 키'
}

export const trustedDay = (at: number): string =>
  `${new Date(at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} 확인`

export const INTERCEPTED = '누군가 연결을 가로채고 있을 때'

export interface ReasonGroup {
  title: string
  reasons: string[]
  /** 신뢰하면 안 되는 때 */
  danger?: boolean
}

/**
 * 바뀐 키의 이유를 신뢰해도 되는 때와 안 되는 때로 나눈다. 비교 창, 개요 상자, 서버 추가가 같이 쓴다.
 * 집 안에서만 쓰는 주소면 다른 네트워크의 같은 주소가 가장 흔해서 맨 앞에 둔다.
 * saved: 저장한 서버. 원래 네트워크로 돌아가면 저절로 다시 연결하는 것은 저장한 서버뿐이다
 */
export function changeGroups(host: string, saved: boolean): ReasonGroup[] {
  const numeric = /^[\d.]+$/.test(host) || host.includes(':')
  const home = /\.local\.?$/i.test(host) || (numeric && addressKind(host, host) === 'lan')
  const elsewhere = '다른 네트워크에 있어서 같은 주소의 다른 기기가 답했을 때'
  return [
    { title: '새 키를 신뢰해도 되는 때', reasons: ['내가 이 서버를 다시 설치했거나 새로 만들었을 때'] },
    {
      title: '신뢰하면 안 되는 때',
      danger: true,
      reasons: [
        ...(home ? [saved ? `${elsewhere}. 원래 네트워크로 돌아가면 저절로 다시 연결돼요` : elsewhere] : []),
        '주소가 다른 사람의 서버로 넘어갔을 때',
        INTERCEPTED
      ]
    }
  ]
}
