// 서버에 남아 아직 돌고 있는 터미널의 알림. 알린 것은 적어 두고 다시 띄우지 않는다
import { useEffect, useRef, useState } from 'react'
import type { LeftoverBridge } from '../../../../shared/bridge/bridge'
import type { LeftoverNotice } from '../../../../shared/models'
import { duration } from '../../lib/format'
import { useData } from '../../stores/data'
import { closeNotices, notify, shortName } from '../../stores/notices'
import { statusOf, terminalOffReason } from '../../lib/status'
import { openTab, useUi } from '../../stores/ui'

const tagOf = (id: string): string => `leftover:${id}`

/** 'python3', 여럿이면 'python3 외 2개'. 앞의 것이 가장 최근에 출력이 있었다 */
export const programText = ({ programs }: Pick<LeftoverNotice, 'programs'>): string =>
  programs.length > 1 ? `${programs[0]} 외 ${programs.length - 1}개` : (programs[0] ?? '')

export function endLeftover(bridge: LeftoverBridge, noticeId: string): void {
  void bridge
    .end(noticeId)
    .catch(() => false)
    .then((done) => {
      if (!done) notify({ tone: 'error', title: '터미널을 끝내지 못했어요', body: '다음에 연결할 때 끝내요' })
    })
}

export function useLeftoverNotices(bridge: LeftoverBridge | undefined): void {
  const [notices, setNotices] = useState<LeftoverNotice[]>([])
  const servers = useData((s) => s.servers)
  const shown = useRef(new Set<string>())

  useEffect(() => {
    if (!bridge) return
    let live = true
    const stop = bridge.onChanged(setNotices)
    // 화면이 듣기 전에 알게 된 것
    void bridge.list().then((all) => live && setNotices(all), () => {})
    return () => {
      live = false
      stop()
    }
  }, [bridge])

  useEffect(() => {
    if (!bridge) return
    const now = new Set(notices.map((notice) => notice.id))
    for (const id of shown.current) if (!now.has(id)) closeNotices(tagOf(id))
    for (const notice of notices) {
      const server = servers.find((s) => s.id === notice.serverId)
      if (!server || shown.current.has(notice.id)) continue
      shown.current.add(notice.id)
      const tag = tagOf(notice.id)
      notify({
        tag,
        tone: 'warning',
        title: `${shortName(server.name)}에 아직 돌고 있는 터미널이 있어요`,
        body: `${programText(notice)} · 마지막 출력 ${duration(Date.now() - notice.lastOutputAt)} 전`,
        actions: [
          {
            label: '열기',
            onClick: () => {
              // 지금 연결돼 있지 않으면 까닭을 말하고 알림을 둔다
              const off = terminalOffReason(statusOf(useData.getState().statuses, server.id))
              if (off) return notify({ tag: `${tag}:off`, tone: 'warning', title: '지금은 열 수 없어요', body: off })
              closeNotices(tag)
              for (const key of notice.keys) openTab(server.id, 'terminal', key)
            }
          },
          {
            label: '끝내기',
            onClick: () => {
              if (useData.getState().settings?.confirm.closeTerminal ?? true) return useUi.setState({ ending: notice })
              closeNotices(tag)
              endLeftover(bridge, notice.id)
            }
          }
        ]
      })
    }
  }, [bridge, notices, servers])
}
