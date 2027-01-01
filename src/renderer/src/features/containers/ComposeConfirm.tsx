// compose 재배포의 확인 창
import { TriangleAlert } from 'lucide-react'
import { revealed } from '../../../../shared/rules/text'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { changeSettings } from '../../stores/data'
import { Command } from './Command'
import { confirmRedeploy, useCompose } from './compose'
import { composeGroups, tildeAll } from './rules'

export function ComposeConfirm({ user }: { user: string }) {
  const asking = useCompose((s) => s.asking)
  if (!asking) return null
  const { plan, ports, access } = asking
  const groups = composeGroups(plan.services)
  const unchanged = !plan.blind && plan.services.every((s) => s.action === 'same' || s.action === 'orphan')
  return (
    <ConfirmDialog
      open
      onCancel={() => useCompose.setState({ asking: null })}
      title="compose를 재배포할까요?"
      description={
        <>
          <p className="max-h-24 overflow-y-auto rounded-md bg-surface-sunken px-3 py-2 font-mono text-small text-ink select-text">
            <Command text={revealed(tildeAll(plan.command, user))} />
          </p>
          {plan.blind && <p className="mt-2">고친 내용을 미리 볼 수 없어요</p>}
          {unchanged && <p className="mt-2">설정이 바뀐 서비스가 없어요</p>}
          <dl className="mt-2 grid max-h-40 grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 overflow-y-auto">
            {groups.map((group) => (
              <div key={`${group.label} ${group.why}`} className="contents">
                <dt className="text-ink-muted">{group.label}</dt>
                <dd title={revealed(group.all)} className="min-w-0 break-words text-ink">
                  {revealed(group.names)}
                  {group.why && <span className="text-ink-muted"> · {group.why}</span>}
                </dd>
              </div>
            ))}
          </dl>
          {plan.unset && (
            <p className="mt-2 flex gap-2 rounded-md bg-warning-soft px-3 py-2 break-words text-ink">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              <span className="min-w-0">서버에 값이 없는 변수가 있어요: {plan.unset.join(', ')}. 빈 값으로 다시 만들어져요</span>
            </p>
          )}
          {ports.length > 0 && <p className="mt-2">다시 만드는 동안 {ports.join('·')} 접속이 잠깐 끊겨요</p>}
          {access && (
            <p className="mt-2 flex gap-2 rounded-md bg-warning-soft px-3 py-2 text-ink">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              이 컨테이너로 서버에 접속하고 있으면 연결이 끊겨요
            </p>
          )}
        </>
      }
      cancelLabel="취소"
      confirmLabel="재배포"
      {...(!access && { dontAskLabel: '다음부터 묻지 않기' })}
      onConfirm={(dontAsk) => {
        if (dontAsk) changeSettings(() => ({ confirm: { composeRedeploy: false } }))
        void confirmRedeploy(asking)
      }}
    />
  )
}
