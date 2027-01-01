// 정지·재시작의 확인 창
import { TriangleAlert } from 'lucide-react'
import { carriesAccess, neededBy } from '../../../../shared/rules/containers'
import { revealed } from '../../../../shared/rules/text'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { changeSettings } from '../../stores/data'
import { shortName } from '../../stores/notices'
import { CHANGE_TEXT, perform, useAsking } from './actions'
import { confirmText } from './rules'

export function ConfirmChange() {
  const asking = useAsking((s) => s.asking)
  if (!asking) return null
  const { serverId, container, all, change } = asking
  const name = shortName(revealed(container.name))
  const { label } = CHANGE_TEXT[change]
  const needs = confirmText(
    container,
    neededBy(container, all).map((one) => shortName(revealed(one.name))),
    change,
    name
  )
  const access = change === 'stop' && carriesAccess(container)
  const close = (): void => useAsking.setState({ asking: null })
  return (
    <ConfirmDialog
      open
      onCancel={close}
      title={`${name} 컨테이너를 ${label}할까요?`}
      description={
        <>
          {needs.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {access && (
            <p className="mt-2 flex gap-2 rounded-md bg-warning-soft px-3 py-2 text-ink">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              이 컨테이너로 서버에 접속하고 있으면 연결이 끊겨요
            </p>
          )}
          {!needs.length && !access && <p>{change === 'stop' ? '다시 시작할 때까지 멈춰 있어요' : '잠깐 끊겨요'}</p>}
        </>
      }
      cancelLabel="취소"
      confirmLabel={label}
      // 접속하는 길의 정지는 꺼 둘 수 없다
      {...(!access && { dontAskLabel: '다음부터 묻지 않기' })}
      onConfirm={(dontAsk) => {
        close()
        if (dontAsk) changeSettings(() => ({ confirm: { stopContainer: false } }))
        void perform(serverId, container, change)
      }}
    />
  )
}
