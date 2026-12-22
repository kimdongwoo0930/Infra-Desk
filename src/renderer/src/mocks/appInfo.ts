// SetAbout 화면
import type { AppInfo } from '../../../shared/models'
import { HOUR } from './timing'

export const appInfo: AppInfo = {
  version: '1.0.3',
  lastCheckedAt: Date.now() - 2 * HOUR,
  releaseNotes: [
    {
      version: '1.0.3',
      date: '11월 26일',
      items: [
        '터미널 다시 연결이 빨라졌어요',
        '컨테이너 로그에서 찾기가 대소문자를 구분하지 않아요',
        '라이트 테마에서 표 글자가 흐리던 문제를 고쳤어요'
      ]
    },
    {
      version: '1.0.2',
      date: '11월 18일',
      items: ['ssh config의 Include를 읽어요', '큰 파일을 열 때 멈추던 문제를 고쳤어요']
    },
    { version: '1.0.1', date: '11월 10일', items: ['Tailscale 기기 목록에 오프라인 기기도 보여요'] }
  ]
}
