// 화면이 터미널에 보낸 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import { isCleanPath, runsWhenTyped } from '../../shared/rules/path'
import { tailCommand } from '../commands/terminal/common/tail'
import { terminalInputMaxChars, terminalSizeMax, terminalUnackedHighBytes, terminalBatchMaxBytes } from '../config/terminal'
import type { LeftoverCleanup } from '../ssh/terminal/leftovers'
import type { Terminals } from '../ssh/terminal/terminals'
import { isContainerId, isId } from './validate'
import { isTabNo } from '../store/terminalData'
import { isRecord } from '../store/jsonDoc'

const isSize = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= terminalSizeMax
/** 한 번에 알릴 수 있는 것은 아직 안 알린 것보다 많지 않다 */
const isBytes = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= terminalUnackedHighBytes + terminalBatchMaxBytes * 2

/** 넣어도 되는 경로만 받는다 */
function tailOf(value: unknown): { path: string; admin: boolean } | undefined {
  if (!isRecord(value)) return undefined
  const { path, admin } = value
  return isCleanPath(path) && !runsWhenTyped(path) ? { path, admin: admin === true } : undefined
}

/** owner는 요청을 보낸 창 */
export function createTerminalHandlers(terminals: Terminals, owner: number, leftovers?: Pick<LeftoverCleanup, 'list' | 'find' | 'take' | 'end'>) {
  return {
    create: (serverId: unknown, cols: unknown, rows: unknown, from?: unknown) => {
      if (!isId(serverId) || !isSize(cols) || !isSize(rows)) return undefined
      const { key, tab: no, restored, tail, container } = isRecord(from) ? from : ({} as Record<string, unknown>)
      const tab = isTabNo(no) ? no : undefined
      if (container !== undefined) {
        // 되살리지도, 남은 것에 붙지도, 글을 넣지도 않는다
        return isContainerId(container) ? terminals.create(owner, serverId, cols, rows, undefined, tab, false, container as string) : undefined
      }
      if (key === undefined) {
        const made = terminals.create(owner, serverId, cols, rows, undefined, tab, restored === true)
        const typed = tailOf(tail)
        if (made && typed) terminals.typeWhenOpen(owner, made.id, tailCommand(typed.path, typed.admin), 'tail -f 명령 입력')
        return made
      }
      // main이 알려 준 번호만 받는다
      if (!isId(key)) return undefined
      const session = leftovers?.find(serverId, key)
      if (!session) return undefined
      // 탭을 만들지 못했으면(상한) 알림이 남아야 다시 열 수 있다
      const made = terminals.create(owner, serverId, cols, rows, session, tab)
      if (made) leftovers!.take(serverId, key)
      return made
    },
    forget: async (serverId: unknown, tab: unknown): Promise<void> => {
      if (isId(serverId) && isTabNo(tab)) await terminals.forget(serverId, tab)
    },
    leftoversList: () => leftovers?.list() ?? [],
    leftoversEnd: async (noticeId: unknown): Promise<boolean> => (isId(noticeId) && leftovers ? leftovers.end(noticeId) : false),
    start: async (id: unknown) => (isId(id) ? terminals.start(owner, id) : ({ ok: false, reason: 'unknown' } as const)),
    write: (id: unknown, text: unknown): boolean =>
      isId(id) && typeof text === 'string' && text.length <= terminalInputMaxChars ? terminals.write(owner, id, text) : false,
    resize: (id: unknown, cols: unknown, rows: unknown): void => {
      if (isId(id) && isSize(cols) && isSize(rows)) terminals.resize(owner, id, cols, rows)
    },
    ack: (id: unknown, bytes: unknown): void => {
      if (isId(id) && isBytes(bytes)) terminals.ack(owner, id, bytes)
    },
    clear: (id: unknown): void => {
      if (isId(id)) terminals.clear(owner, id)
    },
    install: (id: unknown): boolean => (isId(id) ? terminals.install(owner, id) : false),
    close: (id: unknown): void => {
      if (isId(id)) terminals.close(owner, id)
    }
  }
}

/** ipcMain에 올리는 모양 */
export function terminalChannels(terminals: Terminals, owner: number, leftovers?: Pick<LeftoverCleanup, 'list' | 'find' | 'take' | 'end'>) {
  const h = createTerminalHandlers(terminals, owner, leftovers)
  return {
    [INVOKE.terminalCreate]: h.create,
    [INVOKE.terminalStart]: h.start,
    [INVOKE.terminalWrite]: h.write,
    [INVOKE.terminalResize]: h.resize,
    [INVOKE.terminalAck]: h.ack,
    [INVOKE.terminalClear]: h.clear,
    [INVOKE.terminalInstall]: h.install,
    [INVOKE.terminalClose]: h.close,
    [INVOKE.terminalForget]: h.forget,
    [INVOKE.leftoversList]: h.leftoversList,
    [INVOKE.leftoversEnd]: h.leftoversEnd
  } satisfies Record<string, (...args: unknown[]) => unknown>
}
