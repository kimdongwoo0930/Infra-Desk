// 추가할 수 없는 줄의 이름표와 말풍선의 글. 이름표의 말은 여기에서만 정한다

/** Git 전용 서버와 이 기기는 고장이 아니라서 까닭만 적는다 */
export function blockedLabel({ reason, message }: { reason: string; message: string }): { label: string; tip?: string } {
  if (reason === 'not-a-server' || reason === 'this-device') return { label: message }
  return { label: reason === 'invalid' ? 'config 오류' : '등록 불가능', tip: message }
}
