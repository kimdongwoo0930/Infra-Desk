// xterm.js 한 개. 글자를 어디서 받고 어디로 보내는지는 channel만 안다.
// 다시 연결해도 화면의 글은 남는다. tmux에 이어 붙으면 서버의 화면으로 다시 채운다
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal, type IDisposable } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { ClipboardPaste, Copy, Eraser, TextSelect } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { InstallResult, TerminalChannel, TerminalEnd, TerminalMode, TerminalStart } from '../../../../shared/models'
import { scrollbackLines, terminalFontFamily, terminalLineHeight } from '../../config/terminal'
import { ContextMenu } from '../../components/ui/ContextMenu'
import { cx } from '../../components/ui/cx'
import type { MenuEntry } from '../../components/ui/menuEntries'
import { clock } from '../../lib/format'
import { keyText } from '../../lib/osText'
import { copy, paste } from './clipboard'
import { patchCellStyle, withStyleNonce } from './csp'
import { gpuDrawing } from './gpu'
import { patchIme } from './ime/patch'
import { terminalKey } from './keys'
import { guardPaste } from './paste'
import { resetModes, separator } from './reopen'
import { afterLastReset, ignoreServerRequests, limitServerWork } from './safety'
import { watchSelectHint } from './selectHint'
import { terminalTheme } from './theme'
import { ignoreTmuxQueries } from './tmuxSafety'
import { patchViewport } from './viewport'

/** 가려진 탭은 칸을 잴 수 없다. 탭은 모두 같은 자리라 마지막으로 잰 크기로 연다 */
let measured: { cols: number; rows: number } | undefined

export interface TerminalViewEvents {
  onStart(result: TerminalStart): void
  onMode(mode: TerminalMode): void
  onInstall(result: InstallResult): void
  onUntyped(command?: string): void
  /** vim 같은 전체 화면 프로그램이 뜨고 닫힐 때 */
  onFullScreen(full: boolean): void
  onEnd(end: TerminalEnd): void
  /** 친 것이나 붙여넣은 것을 받지 않았다 */
  onRejected(): void
  /** 터미널 화면을 만들지 못했다 */
  onBroken(message: string): void
}

interface Props extends TerminalViewEvents {
  /** 아직 없으면 null */
  channel: TerminalChannel | null
  /** 늘면 끝난 통로를 다시 연다 */
  attempt: number
  /** 보이는 탭인지. 보이게 되면 포커스를 가져온다 */
  active: boolean
  fontSizePx: number
  /** 끊긴 화면은 흐리게 */
  dimmed: boolean
  /** 늘면 포커스를 가져온다. 확인 창에서 터미널에 입력한 뒤 */
  focusAsked: number
}

interface Current {
  terminal: Terminal
  fit: () => void
  gpu: ReturnType<typeof gpuDrawing>
  /** 앞 셸이 끝난 까닭. 새 셸이 열리면 지운다 */
  ended?: TerminalEnd['reason']
  /** 앞 셸이 tmux였다 */
  tmux?: boolean
  /** 한 번이라도 열렸다 */
  opened?: boolean
  /** 마지막으로 연 차례 */
  attempt?: number
  /** 새 셸의 첫 글 앞에 넣을 줄의 글 */
  divider?: string
  /** tmux인 동안 버리는 질의 */
  queries?: IDisposable
}

export function TerminalView({ channel, attempt, active, fontSizePx, dimmed, focusAsked, onStart, onMode, onInstall, onUntyped, onFullScreen, onEnd, onRejected, onBroken }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const current = useRef<Current>(null)
  const events = useRef<TerminalViewEvents>({ onStart, onMode, onInstall, onUntyped, onFullScreen, onEnd, onRejected, onBroken })
  events.current = { onStart, onMode, onInstall, onUntyped, onFullScreen, onEnd, onRejected, onBroken }
  const shown = useRef(active)
  shown.current = active

  useEffect(() => {
    const element = box.current!
    const terminal = new Terminal({
      // Unicode11Addon이 쓰는 unicode 설정은 아직 proposed
      allowProposedApi: true,
      cursorBlink: true,
      // 셸이 열리기 전에 친 글자는 받지 않는다. 안 보이는 글자가 나중에 실행되면 안 된다
      disableStdin: true,
      fontFamily: terminalFontFamily,
      fontSize: fontSizePx,
      // JetBrains Mono는 400과 500만 넣었다
      fontWeightBold: '500',
      lineHeight: terminalLineHeight,
      scrollback: scrollbackLines,
      // 마우스를 받는 프로그램에서도 ⌥를 누르고 끌면 고른다 (Windows는 xterm이 Shift로 한다)
      macOptionClickForcesSelection: true,
      // 오른쪽 클릭은 메뉴만 연다. 맥의 기본은 누른 단어를 골라서, 복사하려던 고른 글이 바뀐다
      rightClickSelectsWord: false,
      theme: terminalTheme()
    })
    const fitting = new FitAddon()
    let flushComposition: () => void
    try {
      terminal.loadAddon(fitting)
      // 이모지를 서버의 셸처럼 2칸으로
      terminal.loadAddon(new Unicode11Addon())
      terminal.unicode.activeVersion = '11'
      ignoreServerRequests(terminal)
      limitServerWork(terminal)
      withStyleNonce(() => terminal.open(element))
      patchViewport(terminal)
      patchCellStyle(terminal)
      flushComposition = patchIme(terminal)
    } catch (error) {
      // xterm의 비공개 이름이 다르면 이 탭에서만 까닭을 보인다
      terminal.dispose()
      element.replaceChildren()
      events.current.onBroken(error instanceof Error ? error.message : String(error))
      return
    }

    // 가려진 탭(폭 0)에서는 재지 않는다
    const fit = (): void => {
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        fitting.fit()
        measured = { cols: terminal.cols, rows: terminal.rows }
      } else if (measured) terminal.resize(measured.cols, measured.rows)
    }
    const gpu = gpuDrawing(terminal)
    current.current = { terminal, fit, gpu }
    if (shown.current) gpu.on()
    const unguard = guardPaste(element, terminal, flushComposition)
    const mac = window.api.os === 'mac'
    const unhint = watchSelectHint(element, terminal, mac)
    if (!mac) {
      terminal.attachCustomKeyEventHandler((event) => {
        const action = event.type === 'keydown' && terminalKey(event, terminal.hasSelection())
        if (!action) return true
        event.preventDefault()
        if (action === 'paste') paste(terminal)
        else copy(terminal, action === 'copy-and-unselect')
        return false
      })
    }
    // 마우스를 받는 프로그램의 오른쪽 클릭은 그 프로그램 것. 메뉴는 ⌥(Shift)를 누르고 연다
    const keepClick = (event: MouseEvent): void => {
      if (terminal.modes.mouseTrackingMode === 'none' || (mac ? event.altKey : event.shiftKey)) return
      event.preventDefault()
      event.stopPropagation()
    }
    element.addEventListener('contextmenu', keepClick)
    terminal.buffer.onBufferChange((buffer) => events.current.onFullScreen(buffer.type === 'alternate'))
    fit()

    const resized = new ResizeObserver(fit)
    resized.observe(element)
    const themed = new MutationObserver(() => (terminal.options.theme = terminalTheme()))
    themed.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    // 글꼴이 늦게 오면 그 전에 잰 글자 폭을 버린다. 값이 달라져야 xterm이 다시 잰다
    const remeasure = (): void => {
      const { fontFamily } = terminal.options
      terminal.options.fontFamily = fontFamily === terminalFontFamily ? `${terminalFontFamily}, monospace` : terminalFontFamily
      fit()
    }
    document.fonts.addEventListener('loadingdone', remeasure)
    // 한글 글꼴은 첫 한글이 오기 전에 읽어 둔다. 늦게 오면 그 사이의 글자 간격이 어긋난다
    void Promise.all([
      document.fonts.load(`${fontSizePx}px "JetBrains Mono"`),
      document.fonts.load(`${fontSizePx}px "InfraDesk Terminal Hangul"`, '한')
    ]).then(() => current.current?.terminal === terminal && remeasure())

    return () => {
      current.current = null
      document.fonts.removeEventListener('loadingdone', remeasure)
      unguard()
      unhint()
      element.removeEventListener('contextmenu', keepClick)
      themed.disconnect()
      resized.disconnect()
      // terminal.dispose()에 맡기면 버리면서 nonce 없는 <style>을 만든다
      gpu.off()
      terminal.dispose()
    }
    // 글자 크기는 아래에서 바꾼다. 다시 만들면 화면 내용이 사라진다
  }, [])

  useEffect(() => {
    const view = current.current
    if (!view || !channel) return
    const { terminal, fit } = view
    let live = true
    let over = false
    // 열려 있는 셸을 새 것으로 바꾸는 것([tmux로 다시 열기])은 그 셸이 끝난 것과 같다
    if (view.opened && !view.ended && view.attempt !== attempt) view.ended = 'exit'
    view.attempt = attempt
    // 앞 셸이 켜 둔 마우스·대체 화면이 남아 있으면 새 셸에 엉뚱한 글자가 간다
    if (view.ended) terminal.write(resetModes)
    /** 열지 못한 시도는 줄을 남기지 않는다 */
    const divide = (): void => {
      if (!view.divider) return
      terminal.write(separator(`${view.divider} ${clock(Date.now())}`))
      view.divider = undefined
    }
    /** 첫 글보다 먼저 온다 */
    const opened = (mode: TerminalMode): void => {
      const tmux = mode.kind === 'tmux'
      // tmux는 셸의 질의에 이미 답했다. xterm의 답까지 가면 셸에 친 글로 들어간다
      view.queries?.dispose()
      view.queries = tmux ? ignoreTmuxQueries(terminal) : undefined
      // 이어 붙었으면 줄 없이 그대로. 서버의 화면으로 다시 채운다
      if (view.ended && !(tmux && mode.resumed)) view.divider = view.ended === 'exit' ? '새 셸' : view.tmux ? '이어 볼 것이 없어 새로 열었어요' : '다시 연결'
      view.ended = undefined
      view.tmux = tmux
      view.opened = true
      events.current.onMode(mode)
    }
    terminal.options.disableStdin = true
    const typed = terminal.onData((data) => {
      void channel.send(data).then((taken) => !taken && live && !over && events.current.onRejected())
    })
    const sizes = terminal.onResize(({ cols, rows }) => channel.resize({ cols, rows }))
    fit()
    void channel
      .open(
        { cols: terminal.cols, rows: terminal.rows },
        {
          mode: (mode) => {
            if (live) opened(mode)
          },
          data: (chunk, drawn) => {
            if (!live) return
            divide()
            terminal.write(typeof chunk === 'string' ? chunk : afterLastReset(chunk), drawn)
          },
          install: (result) => {
            if (live) events.current.onInstall(result)
          },
          untyped: (command) => {
            if (live) events.current.onUntyped(command)
          },
          end: (end) => {
            if (!live) return
            over = true
            view.ended = end.reason
            terminal.options.disableStdin = true
            events.current.onEnd(end)
          }
        }
      )
      .then((result) => {
        if (!live) return
        if (result.ok && !over) terminal.options.disableStdin = false
        events.current.onStart(result)
      })
    return () => {
      live = false
      typed.dispose()
      sizes.dispose()
    }
  }, [channel, attempt])

  useEffect(() => {
    if (!current.current) return
    current.current.terminal.options.fontSize = fontSizePx
    current.current.fit()
  }, [fontSizePx])

  // 칸 크기가 두 그리기에서 조금 다르다. 크기를 재는 ResizeObserver보다 먼저 바꿔야 서버에 두 번 알리지 않는다
  useLayoutEffect(() => {
    if (active) current.current?.gpu.on()
    else current.current?.gpu.off()
  }, [active])

  useEffect(() => {
    if (!active) return
    // 탭을 연 메뉴가 포커스를 돌려놓은 뒤에
    const timer = window.setTimeout(() => {
      current.current?.fit()
      current.current?.terminal.focus()
    })
    return () => window.clearTimeout(timer)
  }, [active, attempt, focusAsked])

  /** 메뉴를 연 때의 모습 */
  const [at, setAt] = useState({ selected: false, writable: false, fullScreen: false, away: false })
  const snapshot = (): void => {
    const terminal = current.current?.terminal
    setAt({
      selected: !!terminal?.hasSelection(),
      writable: !!terminal && !terminal.options.disableStdin,
      // vim 같은 전체 화면을 지우면 한 줄만 남고 프로그램은 다시 그리지 않는다
      fullScreen: terminal?.buffer.active.type === 'alternate',
      // 끊긴 tmux 탭은 서버의 기록을 지울 길이 없어서, 지워도 다시 연결하면 모두 돌아온다
      away: current.current?.tmux === true && current.current.ended === 'lost'
    })
  }
  const run = (action: (terminal: Terminal) => void) => (): void => {
    if (current.current) action(current.current.terminal)
  }
  const mac = window.api.os === 'mac'
  const entries: MenuEntry[] = [
    { type: 'item', label: '복사', icon: <Copy />, shortcut: keyText('copy'), disabled: !at.selected, onSelect: run((t) => copy(t)) },
    { type: 'item', label: '붙여넣기', icon: <ClipboardPaste />, shortcut: keyText('paste'), disabled: !at.writable, onSelect: run(paste) },
    // Windows의 Ctrl+A는 셸이 받는다
    { type: 'item', label: '모두 고르기', icon: <TextSelect />, shortcut: mac ? keyText('selectAll') : undefined, onSelect: run((t) => (t.focus(), t.selectAll())) },
    { type: 'separator' },
    // 서버에 남는 셸은 서버의 기록도 지운다. 두면 다시 연결할 때 돌아온다
    { type: 'item', label: '화면 지우기', icon: <Eraser />, disabled: at.fullScreen || at.away, onSelect: run((t) => (t.focus(), t.clear(), channel?.clear())) }
  ]

  return (
    <ContextMenu entries={entries} onOpen={snapshot}>
      {/* isolate: xterm의 투명한 층(z-index가 있다)이 위에 뜨는 카드의 단추를 가로채지 않게 */}
      <div ref={box} className={cx('absolute inset-x-4 inset-y-3 isolate', dimmed && 'opacity-35')} />
    </ContextMenu>
  )
}
