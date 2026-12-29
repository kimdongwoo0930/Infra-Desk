// 명령을 대신 넣지 못했다는 알림
import type { ReactNode } from 'react'

export function untypedNotice(tag: string, command: string | undefined, { icon, copy, focus }: { icon?: ReactNode; copy: (text: string) => void; focus: () => void }): { tag: string; tone: 'warning'; title: string; body: string; actions?: { label: string; icon?: ReactNode; onClick: () => void }[] } {
  return {
    tag,
    tone: 'warning',
    title: '이 셸에는 명령을 대신 넣을 수 없어요',
    body: '직접 입력해 주세요',
    // 누른 단추에 포커스가 남으면 이어서 붙여넣거나 친 것이 터미널에 가지 않는다
    ...(command && { actions: [{ label: '명령 복사', icon, onClick: () => (copy(command), focus()) }] })
  }
}
