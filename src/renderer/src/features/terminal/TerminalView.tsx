// xterm.js 한 개. 글자를 어디서 받고 어디로 보내는지는 channel만 안다
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import type { TerminalChannel } from '../../../../shared/models'
import { scrollbackLines, terminalFontFamily, terminalLineHeight } from '../../config/terminal'
import { patchCellStyle, withStyleNonce } from './csp'
import { patchIme } from './ime/patch'
import { terminalTheme } from './theme'

interface Props {
  channel: TerminalChannel
  /** 보이는 탭인지. 보이게 되면 포커스를 가져온다 */
  active: boolean
  fontSizePx: number
}

export function TerminalView({ channel, active, fontSizePx }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const current = useRef<{ terminal: Terminal; fit: () => void }>(null)

  useEffect(() => {
    const element = box.current!
    const terminal = new Terminal({
      // Unicode11Addon이 쓰는 unicode 설정은 아직 proposed
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: terminalFontFamily,
      fontSize: fontSizePx,
      // JetBrains Mono는 400과 500만 넣었다
      fontWeightBold: '500',
      lineHeight: terminalLineHeight,
      scrollback: scrollbackLines,
      theme: terminalTheme()
    })
    const fitting = new FitAddon()
    terminal.loadAddon(fitting)
    // 이모지를 서버의 셸처럼 2칸으로
    terminal.loadAddon(new Unicode11Addon())
    terminal.unicode.activeVersion = '11'
    withStyleNonce(() => terminal.open(element))
    patchCellStyle(terminal)
    patchIme(terminal)

    // 가려진 탭(폭 0)에서는 재지 않는다
    const fit = (): void => {
      if (element.clientWidth > 0 && element.clientHeight > 0) fitting.fit()
    }
    current.current = { terminal, fit }
    const sizes = terminal.onResize(({ cols, rows }) => channel.resize(cols, rows))
    const typed = terminal.onData((data) => channel.send(data))
    const stop = channel.onData((data) => terminal.write(data))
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
    void document.fonts.load(`${fontSizePx}px "JetBrains Mono"`).then(() => current.current?.terminal === terminal && remeasure())

    return () => {
      current.current = null
      document.fonts.removeEventListener('loadingdone', remeasure)
      themed.disconnect()
      resized.disconnect()
      stop()
      typed.dispose()
      sizes.dispose()
      terminal.dispose()
    }
    // 글자 크기는 아래에서 바꾼다. 다시 만들면 화면 내용이 사라진다
  }, [channel])

  useEffect(() => {
    if (!current.current) return
    current.current.terminal.options.fontSize = fontSizePx
    current.current.fit()
  }, [fontSizePx])

  useEffect(() => {
    if (!active) return
    // 탭을 연 메뉴가 포커스를 돌려놓은 뒤에
    const timer = window.setTimeout(() => {
      current.current?.fit()
      current.current?.terminal.focus()
    })
    return () => window.clearTimeout(timer)
  }, [active, channel])

  return (
    <div className="relative min-h-0 flex-1 bg-term-bg">
      <div ref={box} className="absolute inset-x-4 inset-y-3" />
    </div>
  )
}
