// lucide에 없는 아이콘. 시안(AddManual)의 SVG를 옮겼다
import { createLucideIcon } from 'lucide-react'

/** 세 점을 이은 모양 */
export const TailscaleIcon = createLucideIcon('tailscale', [
  ['circle', { cx: '12', cy: '5', r: '2', key: 'top' }],
  ['circle', { cx: '5', cy: '19', r: '2', key: 'left' }],
  ['circle', { cx: '19', cy: '19', r: '2', key: 'right' }],
  ['line', { x1: '12', y1: '7', x2: '6', y2: '17', key: 'a' }],
  ['line', { x1: '12', y1: '7', x2: '18', y2: '17', key: 'b' }],
  ['line', { x1: '7', y1: '19', x2: '17', y2: '19', key: 'c' }]
])

/** 상단 바의 패널 접기. 열려 있으면 그쪽 칸이 채워진다 */
const panelIcon = (name: string, x: string, open: boolean) =>
  createLucideIcon(name, [
    ['rect', { x: '3', y: '5', width: '18', height: '14', rx: '3.5', key: 'frame' }],
    ['rect', { x, y: '7.5', width: '4.5', height: '9', rx: '1.2', fill: open ? 'currentColor' : 'none', key: 'side' }]
  ])

export const LeftPanelOpenIcon = panelIcon('left-panel-open', '5.5', true)
export const LeftPanelClosedIcon = panelIcon('left-panel-closed', '5.5', false)
export const RightPanelOpenIcon = panelIcon('right-panel-open', '14', true)
export const RightPanelClosedIcon = panelIcon('right-panel-closed', '14', false)
