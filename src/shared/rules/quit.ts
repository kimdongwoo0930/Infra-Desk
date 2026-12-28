// 끄기를 붙드는 전송과, 그때 보이는 글. main과 화면이 같이 쓴다
import type { Transfer } from '../models/transfer'

/** 지금 옮기거나, 차례를 기다리거나, 덮어쓰는 줄 */
export const movingLine = (line: Transfer): boolean => line.state === 'waiting' || line.state === 'scanning' || line.state === 'running' || line.finishing === true

/** 끄기 전에 물어야 하는 줄. 눌러야 이어지는 멈춤과 물음은 적어 뒀으니 묻지 않는다 */
export const holdsQuit = (line: Transfer): boolean => movingLine(line) || (line.state === 'paused' && line.auto === true)

export const TRANSFER_TITLE = '전송이 아직 끝나지 않았어요'

export function transferBody(lines: Transfer[]): string {
  const held = lines.filter(holdsQuit)
  const counts = (['upload', 'download'] as const)
    .map((direction) => ({ noun: direction === 'upload' ? '업로드' : '다운로드', count: held.filter((line) => line.direction === direction).length }))
    .filter(({ count }) => count > 0)
    .map(({ noun, count }) => `${noun} ${count}개`)
  return `${counts.join('와 ')}가 남았어요. 멈추고 꺼도 다음에 이어서 할 수 있어요`
}

/** 복사와 삭제가 돌 때의 글. closing이면 창을 닫는 것(맥이 아닌 곳) */
export function workSentences(closing: boolean, copying: boolean, removing: boolean): string[] {
  return [
    ...(copying ? [`복사하는 중이에요. ${closing ? '창을 닫으면' : '끄면'} 멈춰요`] : []),
    ...(removing ? [`삭제하는 중이에요. ${closing ? '창을 닫아도' : '꺼도'} 서버에서는 지우던 폴더를 끝까지 지워요`] : [])
  ]
}
