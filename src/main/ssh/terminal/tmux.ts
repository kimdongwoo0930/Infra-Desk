// 제어 모드로 붙은 채널 하나(터미널 탭 하나 = tmux 세션 하나, 창 하나, 칸 하나).
// 입력은 send-keys -H로만 보낸다. 친 글이 tmux의 명령으로 읽히지 않는다. 빈 줄은 연결을 끝내므로 보내지 않는다
import type { ClientChannel } from 'ssh2'
import {
  controlEarlyEntryBytes,
  controlEarlyMaxBytes,
  terminalInputQueueMaxBytes,
  terminalUnackedLowBytes,
  tmuxDropUnackedBytes,
  tmuxInputLineBytes,
  tmuxInputWindowBytes,
  tmuxParkSeconds,
  tmuxRefillDeadlineMs,
  tmuxRefillFallbackLines,
  tmuxRefillMinMs
} from '../../config/terminal'
import { scrollbackLines } from '../../../shared/config/terminal'
import { exactPane, exactSession } from '../../commands/terminal/tmux'
import { createControlParser, unescapeOutput, type ControlLimits, type ControlReply } from './control'
import { historyTooLarge, REFILL_REPLIES, refillData, refillLine } from './refill'

/** 화면으로 보내는 쪽 (flow.ts) */
export interface Screen {
  add(data: Buffer): void
  unacked(): number
}

export interface TmuxOptions {
  session: string
  /** 새 세션에 적는 이 컴퓨터의 난수 */
  pc: string
  /** false면 읽기를 멈출 수 없는 판 */
  pausable: boolean
  /** 그 탭의 붙여넣기 감싸기를 마지막으로 본 것. 다시 붙어도 이어 쓴다 */
  paste?: PasteState
  /** 더 이어 갈 수 없다: 너무 긴 글이 왔거나 다시 채우는 답이 오지 않는다 */
  overflow: () => void
  /** 화면을 비우고 다시 채운다 */
  refilled: () => void
  limits?: ControlLimits & { dropBytes?: number; lowBytes?: number; refillMinMs?: number; refillDeadlineMs?: number; windowBytes?: number; inputMaxBytes?: number }
}

/** tmux가 알려 주지 않아 지나가는 출력에서 본 것. 없으면 본 적이 없다 */
export interface PasteState {
  /** 붙여넣기 감싸기 */
  on?: boolean
  /** 포커스 알림 */
  focus?: boolean
  /** 커서 모양 (CSI Ps SP q의 Ps) */
  cursor?: number
}

/** %output 안의 `ESC [?2004` (ESC는 \033으로 온다). 뒤의 h는 켬, l은 끔 */
const PASTE_MODE = Buffer.from('\\033[?2004')
const FOCUS_MODE = Buffer.from('\\033[?1004')
const CURSOR_END = Buffer.from(' q')
const CSI = '\\033['

/** 마지막으로 켜거나 끈 것. 본 적이 없으면 undefined */
function lastSwitch(text: Buffer, mode: Buffer): boolean | undefined {
  const at = text.lastIndexOf(mode)
  const last = at < 0 ? undefined : text[at + mode.length]
  return last === 0x68 || last === 0x6c ? last === 0x68 : undefined
}

/** 마지막으로 정한 커서 모양. ` q`는 보통 글에도 많아서 앞까지 맞는 것을 뒤에서부터 찾는다 */
function lastCursor(text: Buffer): number | undefined {
  for (let at = text.lastIndexOf(CURSOR_END); at > 0; at = text.lastIndexOf(CURSOR_END, at - 1)) {
    const digit = text[at - 1]! - 0x30
    if (digit >= 0 && digit <= 6 && text.toString('latin1', Math.max(0, at - 1 - CSI.length), at - 1) === CSI) return digit
  }
  return undefined
}

export type TmuxOpened =
  /** resumed: 남아 있던 세션에 붙었다 */
  | { ok: true; resumed: boolean }
  /** serverExited: 꺼지는 중이던 tmux 서버에 걸렸다. 한 번 더 열면 된다 */
  | { ok: false; serverExited: boolean }

/** 열지 못한 까닭을 가리려고 들고 있는 첫 글의 길이 */
const HEAD_BYTES = 4096
const PANE = /^%\d{1,10}$/

export function createTmuxSession(channel: ClientChannel, { session, pc, pausable, paste = {}, overflow, refilled, limits = {} }: TmuxOptions) {
  const { dropBytes = tmuxDropUnackedBytes, lowBytes = terminalUnackedLowBytes, refillMinMs = tmuxRefillMinMs, windowBytes = tmuxInputWindowBytes, inputMaxBytes = terminalInputQueueMaxBytes, refillDeadlineMs = tmuxRefillDeadlineMs } = limits
  let closed = false
  let head = ''
  let attach: () => void = () => {}
  const attached = new Promise<void>((resolve) => (attach = resolve))

  /** 보낸 순서대로 기다리는 답. 한 줄에 명령이 여럿이면 답도 여럿 */
  const waiting: { count: number; replies: ControlReply[]; done: (replies: ControlReply[] | undefined) => void }[] = []

  /** hold: 우리 칸과 새 세션인지를 알기 전 / live: 그대로 보냄 / drop: 다시 채운 것에 들어 있을 글 */
  let mode: 'hold' | 'live' | 'drop' = 'hold'
  let pane = ''
  let early: { pane: string; data: Buffer }[] = []
  let earlyBytes = 0
  let screen: Screen | undefined
  let resumed = false

  /** 화면이 밀려 버리는 중 */
  let behind = false
  let refilling = false
  let lastRefill = 0
  let refillTimer: NodeJS.Timeout | undefined
  /** 다시 채우는 답을 기다리는 가장 긴 시간. 줄여서 다시 묻는 것까지 합쳐 하나 */
  let deadline: NodeJS.Timeout | undefined
  /** 다시 채운 글은 밀린 것으로 치지 않는다 */
  let filled = 0

  /**
   * 3.2 전의 tmux는 다 읽어도 빠르게 쏟아지는 출력을 다 보내지 못해 메모리가 계속 는다.
   * 밀리면 아무것도 찍지 않는 빈 세션으로 옮겨 가 출력을 끊는다. 입력은 세션 이름으로 보내므로 그대로 간다.
   * 연결이 끊기면 빈 세션은 스스로 사라진다(destroy-unattached)
   */
  const park = session.replace('idr_', 'idrp_')
  let parked = false

  function leave(): void {
    if (parked) return
    parked = true
    void command(`new-session -d -s ${park} 'exec sleep ${tmuxParkSeconds}' ; switch-client -t ${exactSession(park)} ; set-option -t ${exactPane(park)} destroy-unattached on`, 3)
  }

  /** 조각 사이에서 잘린 것을 잇는 꼬리 */
  let tail: Buffer = Buffer.alloc(0)

  function watchModes(raw: Buffer): void {
    for (const text of [Buffer.concat([tail, raw.subarray(0, PASTE_MODE.length)]), raw]) {
      paste.on = lastSwitch(text, PASTE_MODE) ?? paste.on
      paste.focus = lastSwitch(text, FOCUS_MODE) ?? paste.focus
      paste.cursor = lastCursor(text) ?? paste.cursor
    }
    tail = Buffer.from(raw.length >= PASTE_MODE.length ? raw.subarray(-PASTE_MODE.length) : Buffer.concat([tail, raw]).subarray(-PASTE_MODE.length))
  }

  function output(from: string, raw: Buffer): void {
    if (mode === 'hold') {
      if (!PANE.test(from)) return
      early.push({ pane: from, data: Buffer.from(raw) })
      earlyBytes += raw.length + controlEarlyEntryBytes
      while (earlyBytes > controlEarlyMaxBytes) earlyBytes -= early.shift()!.data.length + controlEarlyEntryBytes
      return
    }
    // 같은 소켓의 다른 세션 소식도 온다
    if (from !== pane) return
    // 버리는 동안의 것도 본다
    watchModes(raw)
    if (mode === 'drop' || !screen) return
    if (!pausable && screen.unacked() > dropBytes + filled) {
      // 읽기를 멈추면 서버의 tmux가 메모리를 끝없이 쌓는다. 계속 읽고 버린 뒤, 화면이 따라오면 다시 채운다
      behind = true
      mode = 'drop'
      leave()
      return
    }
    screen.add(unescapeOutput(raw))
  }

  const parser = createControlParser(
    {
      attached: () => attach(),
      expected: () => waiting.length > 0,
      output,
      overflow,
      reply(reply) {
        const next = waiting[0]
        if (!next) return
        next.replies.push(reply)
        // 명령이 실패하면 그 줄의 뒤 명령은 돌지 않는다
        if (reply.ok && next.replies.length < next.count) return
        waiting.shift()
        next.done(next.replies)
      }
    },
    // 3.2 전의 판만 %end가 앞 줄에 붙는다. 읽기를 멈출 수 없는 판과 같다
    { ...limits, gluedEnd: !pausable }
  )

  /** 이 뒤로는 읽지 않고, 기다리던 것은 답이 없는 것으로 끝낸다 */
  function end(): void {
    if (closed) return
    closed = true
    clearTimeout(refillTimer)
    clearTimeout(deadline)
    parser.close()
    early = []
    attach()
    for (const { done } of waiting.splice(0)) done(undefined)
  }

  const read = (data: Buffer): void => {
    if (mode === 'hold' && head.length < HEAD_BYTES) head += data.toString('utf8', 0, HEAD_BYTES)
  }
  channel.on('data', (data: Buffer) => {
    if (closed) return
    read(data)
    parser.push(data)
  })
  channel.stderr.on('data', read)
  channel.on('error', () => {})
  channel.stderr.on('error', () => {})
  channel.once('close', end)

  function command(line: string, count = 1): Promise<ControlReply[] | undefined> {
    if (closed || !line) return Promise.resolve(undefined)
    return new Promise((done) => {
      waiting.push({ count, replies: [], done })
      channel.write(`${line}\n`)
    })
  }

  /** 답을 처리하는 것과 출력을 읽는 것이 같은 조각에 있어도 순서가 지켜지게, 약속(await)을 거치지 않는다 */
  function requestRefill(): void {
    if (refilling || closed) return
    refilling = true
    behind = false
    mode = 'drop'
    // 옮겨 가 있었으면 돌아오는 것과 읽는 것을 한 줄로. 빈 세션은 떠나는 순간 사라진다
    const back = parked ? [`switch-client -t ${exactSession(session)}`] : []
    parked = false
    // 칸의 글이 답의 끝을 흉내 내면 진짜 답이 오지 않는다. 끊긴 것으로 쳐서 [다시 연결]이 나오게 한다 (세션은 둔다)
    deadline = setTimeout(overflow, refillDeadlineMs)
    askRefill(back, [scrollbackLines, ...tmuxRefillFallbackLines])
  }

  /** 기록의 답이 상한을 넘으면 줄여서 다시 묻는다. 그동안의 출력은 다음 답에 들어 있어 계속 버린다 */
  function askRefill(back: string[], [history = 0, ...fewer]: number[]): void {
    waiting.push({
      count: back.length + REFILL_REPLIES,
      replies: [],
      done(replies) {
        // 그 사이에 셸이 끝나 세션이 없다. 빈 세션을 지우면 채널이 닫힌다
        const gone = back.length > 0 && replies !== undefined && !replies[0]?.ok
        const read = gone ? undefined : replies?.slice(back.length)
        if (read && historyTooLarge(read) && fewer.length) return askRefill([], fewer)
        clearTimeout(deadline)
        refilling = false
        lastRefill = performance.now()
        if (gone) return void command(`kill-session -t ${exactSession(park)}`)
        const data = read && refillData(read, history, paste.on, paste)
        mode = 'live'
        if (!data || !screen) return
        refilled()
        filled = data.length
        screen.add(data)
      }
    })
    channel.write(`${[...back, refillLine(session, history)].join(' ; ')}\n`)
  }

  return {
    get closed(): boolean {
      return closed
    },

    /** 붙고, 크기를 알리고, 새 세션인지 본다 */
    async open(cols: number, rows: number, timeoutMs: number): Promise<TmuxOpened> {
      const failed = (): TmuxOpened => ({ ok: false, serverExited: head.includes('server exited unexpectedly') })
      // 서버가 닫힘에 답하지 않아도 여기서 끝낸다
      const timer = setTimeout(() => {
        end()
        channel.close()
      }, timeoutMs)
      try {
        await attached
        // 3.2보다 낮으면 크기를 알리기 전에는 붙어 있지 않은 것으로 쳐서, 다른 PC의 정리에 걸린다
        const size = await command(`refresh-client -C ${cols},${rows}`)
        if (!size?.[0]?.ok) return failed()
        const found = await command(`display-message -p -t ${exactPane(session)} '#{pane_id}|#{@infradesk}'`)
        const line = found?.[0]?.ok ? (found[0].lines[0]?.toString('utf8') ?? '') : ''
        const at = line.indexOf('|')
        pane = line.slice(0, at)
        if (!/^%\d+$/.test(pane)) return failed()
        resumed = line.length > at + 1
        if (!resumed) await command(`set-option -t ${exactPane(session)} @infradesk "v1 pc=${pc}"`)
        return closed ? failed() : { ok: true, resumed }
      } finally {
        clearTimeout(timer)
      }
    },

    /** 화면에 보내기 시작한다. 남아 있던 세션이면 먼저 다시 채운다 */
    start(to: Screen): void {
      screen = to
      const kept = early
      early = []
      earlyBytes = 0
      head = ''
      if (resumed) return requestRefill()
      mode = 'live'
      for (const { pane: from, data } of kept) output(from, data)
    },

    /** 화면이 그렸다고 알린 뒤에 부른다 */
    drawn(): void {
      if (!screen || screen.unacked() > lowBytes) return
      filled = 0
      if (!behind || refillTimer) return
      refillTimer = setTimeout(
        () => {
          refillTimer = undefined
          requestRefill()
        },
        Math.max(0, lastRefill + refillMinMs - performance.now())
      )
    },

    /** 너무 많이 밀려 있으면 받지 않고 false */
    write: createKeys({ session, command, windowBytes, maxBytes: inputMaxBytes }),

    /** 지금 화면 위의 기록을 지운다. 화면에 보이는 줄은 남는다 */
    clearHistory(): void {
      void command(`clear-history -t ${exactPane(session)}`)
    },

    resize(cols: number, rows: number): void {
      void command(`refresh-client -C ${cols},${rows}`)
    },

    /** 세션을 끝낸다. 끝나면 채널이 닫힌다 */
    kill(): void {
      mode = 'drop'
      behind = false
      clearTimeout(refillTimer)
      // 빈 세션에 가 있으면 그것까지 지워야 채널이 닫힌다
      if (parked) void command(`kill-session -t ${exactSession(session)} ; kill-session -t ${exactSession(park)}`, 2)
      else void command(`kill-session -t ${exactSession(session)}`)
    }
  }
}

/** 친 글을 send-keys -H 줄로. 답을 받지 않은 것이 많으면 기다린다 */
function createKeys({ session, command, windowBytes, maxBytes }: { session: string; command: (line: string) => Promise<unknown>; windowBytes: number; maxBytes: number }) {
  const queue: Buffer[] = []
  let queued = 0
  let sent = 0

  function pump(): void {
    while (sent < windowBytes && queue.length) {
      const first = queue[0]!
      const piece = first.subarray(0, tmuxInputLineBytes)
      if (piece.length === first.length) queue.shift()
      else queue[0] = first.subarray(piece.length)
      sent += piece.length
      void command(`send-keys -t ${exactPane(session)} -H ${piece.toString('hex').replace(/..(?=.)/g, '$& ')}`).then((replies) => {
        sent -= piece.length
        queued -= piece.length
        if (replies) pump()
      })
    }
  }

  return (text: string): boolean => {
    const data = Buffer.from(text, 'utf8')
    if (queued + data.length > maxBytes) return false
    if (!data.length) return true
    queued += data.length
    queue.push(data)
    pump()
    return true
  }
}
