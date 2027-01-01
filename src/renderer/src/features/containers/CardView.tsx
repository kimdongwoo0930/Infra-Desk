// 카드(초안 2): 스택마다 구역, 그 안에 카드. 홈의 카드와 같은 간격과 모양
import { ContextMenu } from '../../components/ui/ContextMenu'
import { revealed } from '../../../../shared/rules/text'
import { StackHead, type ViewProps } from './ListView'
import { Dot, Name, OneOff, Ports, State } from './parts'
import { cpuText, memoryText } from './rules'

export function CardView({ stacks, view, now, stale, user, onPick, menu, compose }: ViewProps) {
  return (
    <div className="flex flex-col gap-5 px-5 py-4">
      {stacks.map((stack) => (
        <section key={stack.project ?? ''} aria-label={revealed(stack.title)}>
          <div className="mb-2.5 flex items-center gap-2.5">
            <StackHead stack={stack} user={user} compose={compose(stack)} />
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
            {stack.containers.map((container) => (
              <li key={container.id} className="flex">
                <ContextMenu entries={menu(container)}>
                <button type="button" data-container={container.id} onClick={() => onPick(container)} className="flex min-h-29 w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-3 text-left hover:bg-surface-hover">
                  <span className="flex min-w-0 items-center gap-2">
                    <Dot container={container} stale={stale} busy={view.busy?.[container.id]} />
                    <Name container={container} className="flex-1 text-body font-semibold" />
                    <OneOff container={container} />
                  </span>
                  <State container={container} now={now} stale={stale} busy={view.busy?.[container.id]} className="text-small" />
                  <span className="flex min-w-0 min-h-4">
                    <Ports container={container} inline />
                  </span>
                  <span className="mt-auto grid grid-cols-2 gap-2.5 text-small">
                    <span>
                      <span className="text-ink-muted">CPU</span>
                      <b className="block tabular-nums">{cpuText(view.usage?.[container.id])}</b>
                    </span>
                    <span>
                      <span className="text-ink-muted">메모리</span>
                      <b className="block tabular-nums">{memoryText(view.usage?.[container.id])}</b>
                    </span>
                  </span>
                </button>
                </ContextMenu>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
