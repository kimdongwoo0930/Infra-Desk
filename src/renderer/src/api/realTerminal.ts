// 진짜 서버의 셸. main이 번호를 만들고, 그 번호의 소식만 여기로 나눠 준다
import type { TerminalBridge } from '../../../shared/bridge/bridge'
import type { TerminalChannel, TerminalSink, TerminalSize, TerminalStart } from '../../../shared/models'
import type { TerminalSupport } from './terminal'

export function realTerminal(bridge: TerminalBridge): TerminalSupport {
  const sinks = new Map<string, TerminalSink>()
  bridge.onEvent((event) => {
    const sink = sinks.get(event.id)
    if (!sink) return
    if (event.type === 'data') {
      const { id, data } = event
      // 다 그린 만큼만 알린다. 그래야 main이 서버를 멈추고 다시 읽는다
      return sink.data(data, () => sinks.has(id) && void bridge.ack(id, data.byteLength))
    }
    if (event.type === 'refill') return sink.refill?.()
    sinks.delete(event.id)
    sink.end({ reason: event.reason, at: event.at, code: event.code })
  })

  function open(serverId: string): TerminalChannel {
    let id: string | undefined
    let closed = false
    let opening: Promise<TerminalStart> | undefined
    let latest: TerminalSize | undefined

    async function start(size: TerminalSize, sink: TerminalSink): Promise<TerminalStart> {
      const info = await bridge.create(serverId, size.cols, size.rows)
      if (!info) return { ok: false, reason: 'unknown' }
      if (closed) {
        void bridge.close(info.id)
        return { ok: false, reason: 'cancelled' }
      }
      id = info.id
      sinks.set(id, sink)
      // 번호를 받는 사이에 크기가 바뀌었다
      if (latest) void bridge.resize(id, latest.cols, latest.rows)
      const result = await bridge.start(id)
      if (!result.ok) sinks.delete(info.id)
      return result
    }

    return {
      open: (size, sink) => (opening ??= start(size, sink)),
      send: (data) => (id ? bridge.write(id, data) : Promise.resolve(false)),
      resize(size) {
        latest = size
        if (id) void bridge.resize(id, size.cols, size.rows)
      },
      close() {
        closed = true
        if (!id) return
        sinks.delete(id)
        void bridge.close(id)
      }
    }
  }

  return { open }
}
