// 하던 화면 이어가기. 화면이 모양을 보내면 적어 두고, 다시 열 때 터미널 기록과 맞춰 돌려준다.
// 세션 이름은 여기서도 화면에 보내지 않는다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import type { RestoredScreen, ScreenLayout } from '../../shared/models/screen'
import { screenTabKind } from '../../shared/rules/screenTab'
import type { DataService } from '../store/dataService'
import { parseLayout } from '../store/screenData'

export function createScreenHandlers(data: DataService) {
  /** 설정을 껐으면 켤 때 비운다. 남은 세션은 12시간 정리와 알림이 맡는다 */
  if (!data.settings.get().general.restoreSession) {
    void data.screen.clear()
    void data.terminal.clearTabs()
  }
  let after: RestoredScreen['after'] = 'restart'

  function restore(): RestoredScreen {
    const layout = data.screen.get()
    const known = new Set(data.servers.list().map((server) => server.id))
    const result: RestoredScreen = {
      after,
      view: layout.view && known.has(layout.view) ? layout.view : null,
      servers: {},
      terminals: {},
      suspect: data.screen.opening(),
      ...(layout.monitoringRange && { monitoringRange: layout.monitoringRange })
    }
    after = 'reopen'
    for (const id of known) {
      const saved = data.terminal.tabs(id)
      const terminals = Object.fromEntries(saved.map(({ no, session }) => [`terminal-${no}`, { tmux: session !== undefined }]))
      const entry = layout.servers[id]
      // 끝난 셸과 열지 못한 탭은 기록이 없어서 빠진다
      const tabs = (entry?.tabs ?? []).filter((tab) => {
        const kind = screenTabKind(tab)
        return kind === 'terminal' ? Object.hasOwn(terminals, tab) : kind !== undefined
      })
      // 모양을 적기 전에 꺼진 것
      tabs.push(...Object.keys(terminals).filter((tab) => !tabs.includes(tab)))
      const tree = entry?.tree
      if (!tabs.length && !tree) continue
      result.servers[id] = { tabs, active: entry && tabs.includes(entry.active) ? entry.active : 'overview', ...(tree && { tree }) }
      result.terminals[id] = terminals
    }
    return result
  }

  function save(value: unknown): void {
    const layout: ScreenLayout | null = parseLayout(value)
    if (layout) data.screen.save(layout)
  }

  return { restore, save, opening: data.screen.mark, claimMarkNotice: data.screen.claimMarkNotice }
}

export type ScreenHandlers = ReturnType<typeof createScreenHandlers>

/** ipcMain에 올리는 모양 */
export const screenChannels = (h: ScreenHandlers) =>
  ({
    [INVOKE.screenRestore]: h.restore,
    [INVOKE.screenSave]: h.save,
    [INVOKE.screenOpening]: h.opening,
    [INVOKE.screenMarkNotice]: h.claimMarkNotice
  }) satisfies Record<string, (...args: unknown[]) => unknown>
