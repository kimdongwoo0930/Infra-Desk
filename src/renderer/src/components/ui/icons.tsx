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
