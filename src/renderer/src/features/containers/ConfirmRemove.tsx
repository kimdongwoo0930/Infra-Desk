// 삭제의 확인 창. 되돌릴 수 없어서 늘 묻는다
import { revealed } from '../../../../shared/rules/text'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { shortName } from '../../stores/notices'
import { remove, useRemoving } from './actions'
import { removeText } from './rules'

/** partial: 컨테이너가 많아 목록을 다 읽지 않았다 */
export function ConfirmRemove({ user, partial }: { user: string; partial: boolean }) {
  const asking = useRemoving((s) => s.asking)
  if (!asking) return null
  const { serverId, container, all } = asking
  const close = (): void => useRemoving.setState({ asking: null })
  return (
    <ConfirmDialog
      open
      tone="danger"
      onCancel={close}
      title={`${shortName(revealed(container.name))} 컨테이너를 삭제할까요?`}
      description={removeText(container, all, user, partial).map((line) => (
        <p key={line}>{line}</p>
      ))}
      cancelLabel="취소"
      confirmLabel="삭제"
      onConfirm={() => {
        close()
        void remove(serverId, container)
      }}
    />
  )
}
