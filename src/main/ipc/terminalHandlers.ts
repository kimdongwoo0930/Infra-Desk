// 화면이 터미널에 보낸 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import { terminalInputMaxChars, terminalSizeMax, terminalUnackedHighBytes, terminalBatchMaxBytes } from '../config/terminal'
import type { Terminals } from '../ssh/terminal/terminals'
import { isId } from './validate'

const isSize = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= terminalSizeMax
/** 한 번에 알릴 수 있는 것은 아직 안 알린 것보다 많지 않다 */
const isBytes = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= terminalUnackedHighBytes + terminalBatchMaxBytes * 2

/** owner는 요청을 보낸 창 */
export function createTerminalHandlers(terminals: Terminals, owner: number) {
  return {
    create: (serverId: unknown, cols: unknown, rows: unknown) =>
      isId(serverId) && isSize(cols) && isSize(rows) ? terminals.create(owner, serverId, cols, rows) : undefined,
    start: async (id: unknown) => (isId(id) ? terminals.start(owner, id) : ({ ok: false, reason: 'unknown' } as const)),
    write: (id: unknown, text: unknown): boolean =>
      isId(id) && typeof text === 'string' && text.length <= terminalInputMaxChars ? terminals.write(owner, id, text) : false,
    resize: (id: unknown, cols: unknown, rows: unknown): void => {
      if (isId(id) && isSize(cols) && isSize(rows)) terminals.resize(owner, id, cols, rows)
    },
    ack: (id: unknown, bytes: unknown): void => {
      if (isId(id) && isBytes(bytes)) terminals.ack(owner, id, bytes)
    },
    close: (id: unknown): void => {
      if (isId(id)) terminals.close(owner, id)
    }
  }
}

/** ipcMain에 올리는 모양 */
export function terminalChannels(terminals: Terminals, owner: number) {
  const h = createTerminalHandlers(terminals, owner)
  return {
    [INVOKE.terminalCreate]: h.create,
    [INVOKE.terminalStart]: h.start,
    [INVOKE.terminalWrite]: h.write,
    [INVOKE.terminalResize]: h.resize,
    [INVOKE.terminalAck]: h.ack,
    [INVOKE.terminalClose]: h.close
  } satisfies Record<string, (...args: unknown[]) => unknown>
}
