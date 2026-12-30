// 상태의 이름표. 화면과 main(연결 기록)이 같이 쓴다
import type { ServerStatus } from '../models/status'

export const statusText: Record<ServerStatus['kind'], string> = {
  connected: '연결됨',
  'trust-needed': '지문 확인 필요',
  'input-needed': '입력 필요',
  'key-changed': '지문 바뀜',
  checking: '확인 중',
  unreachable: '응답 없음',
  'auth-failed': '인증 실패',
  'tailscale-off': 'Tailscale 꺼짐',
  unknown: '확인 안 함'
}
