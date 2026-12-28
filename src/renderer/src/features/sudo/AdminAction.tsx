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

/** 누른 버튼은 열리면서 사라진다. 그 폴더의 줄(뿌리면 첫 줄)로 포커스를 돌려준다. 줄이 오기를 잠깐 기다린다 */
function refocus(path: string, tries = 10): void {
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    const row =
      [...document.querySelectorAll<HTMLElement>('[data-path]')].find((element) => element.dataset['path'] === path) ??
      document.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
    if (row) row.focus()
    else if (tries > 0) refocus(path, tries - 1)
  }, 100)
}

export function AdminAction({ serverId, path, code, inline = false }: { serverId: string; path: string; code: string; inline?: boolean }) {
  const mac = code === 'mac-protected'
  return (
    <Button size="sm" className={inline ? 'flex-none' : undefined} onClick={() => (mac ? showMacHow() : void askOpen(serverId, path).then((ok) => ok && refocus(path)))}>
      {mac ? '여는 방법' : '관리자 권한으로 열기'}
    </Button>
  )
}
