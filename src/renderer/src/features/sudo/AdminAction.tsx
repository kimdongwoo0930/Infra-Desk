// 거절된 폴더·파일 아래의 버튼: [관리자 권한으로 열기], 맥의 보호면 [여는 방법]
import { Button } from '../../components/ui/Button'
import { CANCEL, choose } from '../editor/ask'
import { askOpen } from './ask'

/** 비밀번호로는 풀리지 않는다. 그 맥에서 켜야 한다 */
const showMacHow = (): void =>
  void choose({
    title: '여는 방법',
    body: '그 맥의 시스템 설정 → 일반 → 공유 → 원격 로그인 ⓘ → "원격 사용자의 전체 디스크 접근 허용"을 켜 주세요',
    choices: [{ ...CANCEL, label: '닫기' }]
  })

export function AdminAction({ serverId, code, inline = false }: { serverId: string; code: string; inline?: boolean }) {
  const mac = code === 'mac-protected'
  return (
    <Button size="sm" variant={inline ? 'ghost' : 'secondary'} className={inline ? 'flex-none text-accent-ink' : undefined} onClick={() => (mac ? showMacHow() : void askOpen(serverId))}>
      {mac ? '여는 방법' : '관리자 권한으로 열기'}
    </Button>
  )
}
