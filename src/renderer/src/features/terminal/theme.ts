// 터미널의 색은 토큰(--id-term-*)에서 읽는다
import type { ITheme } from '@xterm/xterm'

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

export function terminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string): string => style.getPropertyValue(`--id-${name}`).trim()
  const colors = Object.fromEntries(
    ANSI.flatMap((name) => [
      [name, token(`term-${name}`)],
      [`bright${name[0]!.toUpperCase()}${name.slice(1)}`, token(`term-bright-${name}`)]
    ])
  )
  return {
    ...colors,
    background: token('term-bg'),
    foreground: token('term-ink'),
    cursor: token('term-ink'),
    cursorAccent: token('term-bg'),
    selectionBackground: token('term-selection')
  }
}
