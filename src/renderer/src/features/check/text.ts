// 연결 확인의 이름과 글. 서버 추가, 개요, 여러 대 확인이 같이 쓴다
import type { CheckStep, CheckStepId, ConnectionCheck, DraftAuth } from '../../../../shared/models'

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

const AUTH_PLAIN: Record<DraftAuth['kind'], string> = {
  key: '서버가 이 키를 받아주지 않아요',
  'key-path': '서버가 이 키를 받아주지 않아요',
  agent: '서버가 ssh-agent의 키를 받아주지 않아요',
  password: '비밀번호가 맞지 않아요',
  'tailscale-ssh': 'Tailscale SSH가 접속을 거절했어요'
}

/** 실패한 단계를 쉬운 말로. 서버가 준 말은 아래에 작게 */
export function failureText(step: CheckStep, auth: DraftAuth): { title: string; detail: string } {
  const detail = step.detail ?? ''
  if (step.changedKey) return { title: '전에 신뢰한 키와 다름', detail }
  if (step.id !== 'auth') return { title: `${STEP_NAMES[step.id]} 실패`, detail }
  const [head = '', ...rest] = detail.split(' · ')
  if (step.reason === 'key-missing') return { title: head, detail: rest.join(' · ') }
  return { title: AUTH_PLAIN[auth.kind], detail: detail === AUTH_PLAIN[auth.kind] ? '' : detail }
}

/** 화면 읽기 프로그램에 알릴 지금 모습 */
export function announce(check: ConnectionCheck | null | undefined): string {
  if (!check) return ''
  if (check.result === 'ok') return '연결 확인을 모두 통과했어요'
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
  `${new Date(at).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} 신뢰`

export const CHANGE_REASONS = ['서버를 다시 설치했거나 OS를 바꿨을 때', 'IP가 다른 서버로 넘어갔을 때', '누군가 연결을 가로채고 있을 때']
