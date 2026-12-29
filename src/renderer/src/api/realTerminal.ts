// 진짜 서버의 셸. main이 번호를 만들고, 그 번호의 소식만 여기로 나눠 준다
import type { LeftoverBridge, TerminalBridge, TerminalFrom } from '../../../shared/bridge/bridge'
import type { TerminalChannel, TerminalEvent, TerminalSink, TerminalSize, TerminalStart } from '../../../shared/models'
import type { TerminalSupport } from './terminal'

export function realTerminal(bridge: TerminalBridge, leftovers: LeftoverBridge): TerminalSupport {
  const listeners = new Map<string, (event: TerminalEvent) => void>()
  bridge.onEvent((event) => listeners.get(event.id)?.(event))

  function open(serverId: string, from: TerminalFrom, tmux = false): TerminalChannel {
    let id: string | undefined
    let closed = false
    let opening: Promise<TerminalStart> | undefined
    let latest: TerminalSize | undefined
    let sink: TerminalSink | undefined
    /** tmux로 연 탭. main이 그 번호로 세션을 쥐고 있어서 같은 번호로 다시 연다 */
    let kept = from.key !== undefined || tmux
    /** 일반 셸이 끝난 번호. 다시 열 때 버린다 */
    let spent = false
    /** 다음 open에서 지금 셸을 새 것으로 바꾼다 */
    let replace = false

    function listen(event: TerminalEvent): void {
      if (event.type === 'mode') {
        if (event.mode.kind === 'tmux') kept = true
        return sink?.mode?.(event.mode)
      }
      if (event.type === 'data') {
        const { id: from, data } = event
        // 다 그린 만큼만 알린다. 그래야 main이 서버를 멈추고 다시 읽는다
        return sink?.data(data, () => listeners.has(from) && void bridge.ack(from, data.byteLength))
      }
      if (event.type === 'refill') return sink?.refill?.()
      if (event.type === 'install') return sink?.install?.(event.result)
      if (event.type === 'untyped') return sink?.untyped?.(event.command)
      listeners.delete(event.id)
      opening = undefined
      spent = !kept
      sink?.end({ reason: event.reason, at: event.at, code: event.code })
    }

    function forget(): void {
      if (!id) return
      listeners.delete(id)
      void bridge.close(id)
      id = undefined
    }

    async function start(size: TerminalSize): Promise<TerminalStart> {
      if (spent) forget()
      spent = false
      // 새 번호를 받은 뒤에 앞의 것을 닫는다. 먼저 닫으면 마지막 탭일 때 연결까지 닫힌다
      const old = replace ? id : undefined
      if (old) {
        listeners.delete(old)
        id = undefined
      }
      replace = false
      const again = id !== undefined
      if (!id) {
        const info = await bridge.create(serverId, size.cols, size.rows, from)
        if (old) void bridge.close(old)
        if (!info) return { ok: false, reason: 'unknown' }
        if (closed) {
          void bridge.close(info.id)
          return { ok: false, reason: 'cancelled' }
        }
        id = info.id
      }
      const mine = id
      listeners.set(mine, listen)
      // 번호를 받는 사이나 끊긴 동안에 크기가 바뀌었다
      const now = latest ?? (again ? size : undefined)
      if (now) void bridge.resize(mine, now.cols, now.rows)
      const result = await bridge.start(mine)
      // 한 번 열렸으면 다시 열 때는 넣지 않는다
      if (result.ok) from = { ...from, tail: undefined }
      if (!result.ok) {
        opening = undefined
        listeners.delete(mine)
        // 일반 셸은 main이 번호를 버렸다
        if (!kept || result.reason === 'unknown') {
          id = undefined
          kept = false
        }
      }
      return result
    }

    return {
      open(size, to) {
        sink = to
        return (opening ??= start(size))
      },
      send: (data) => (id ? bridge.write(id, data) : Promise.resolve(false)),
      resize(size) {
        latest = size
        if (id) void bridge.resize(id, size.cols, size.rows)
      },
      clear() {
        if (id) void bridge.clear(id)
      },
      install: () => (id ? bridge.install(id) : Promise.resolve(false)),
      reopen() {
        replace = true
        opening = undefined
      },
      close() {
        closed = true
        forget()
      }
    }
  }

  return { open, leftovers, forget: (serverId, tab) => void bridge.forget(serverId, tab) }
}
