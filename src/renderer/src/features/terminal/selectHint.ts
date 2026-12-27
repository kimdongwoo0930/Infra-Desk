// vim·tmux·htop처럼 마우스를 받는 프로그램에서는 그냥 끌면 고를 수 없다. 처음 한 번만 알려 준다
import type { Terminal } from '@xterm/xterm'
import { selectHintDragPx } from '../../config/terminal'
import { notify } from '../../stores/notices'

const SEEN = 'infradesk.hint.terminalSelect'

export function watchSelectHint(box: HTMLElement, terminal: Terminal, mac: boolean): () => void {
  let from: { x: number; y: number } | undefined
  const down = (event: MouseEvent): void => {
    const plain = event.button === 0 && !(mac ? event.altKey : event.shiftKey)
    const taken = terminal.modes.mouseTrackingMode !== 'none'
    from = plain && taken && !localStorage.getItem(SEEN) ? { x: event.clientX, y: event.clientY } : undefined
  }
  const move = (event: MouseEvent): void => {
    if (!from || !(event.buttons & 1) || Math.hypot(event.clientX - from.x, event.clientY - from.y) < selectHintDragPx) return
    from = undefined
    localStorage.setItem(SEEN, '1')
    notify({ tag: 'terminal-select', tone: 'info', title: `${mac ? '⌥' : 'Shift'}를 누르고 끌면 글을 고를 수 있어요` })
  }
  // xterm이 마우스 이벤트를 멈추기 전에 받는다
  box.addEventListener('mousedown', down, true)
  box.addEventListener('mousemove', move, true)
  return () => {
    box.removeEventListener('mousedown', down, true)
    box.removeEventListener('mousemove', move, true)
  }
}
