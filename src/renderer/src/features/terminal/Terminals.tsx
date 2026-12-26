// 열린 터미널 전부. 다른 탭이나 화면에 가도 내용이 남게 지우지 않고 가려 둔다
import type { TerminalSupport } from '../../api/terminal'
import { useData } from '../../stores/data'
import { tabsOf, useUi } from '../../stores/ui'
import { TerminalTab } from './TerminalTab'

export function Terminals({ support }: { support: TerminalSupport }) {
  const servers = useData((s) => s.servers)
  const view = useUi((s) => s.view)
  const tabs = useUi((s) => s.tabs)
  return servers.flatMap((server) =>
    tabsOf(tabs, server.id)
      .tabs.filter((tab) => tab.kind === 'terminal')
      .map((tab) => {
        const active = view.kind === 'server' && view.serverId === server.id && tabsOf(tabs, server.id).activeId === tab.id
        return (
          <div key={`${server.id}:${tab.id}`} hidden={!active} className="absolute inset-0">
            <TerminalTab server={server} tabId={tab.id} support={support} active={active} />
          </div>
        )
      })
  )
}
