import { useLayoutEffect, useState } from 'react'
import type { HomeCard } from '../../../../shared/models/overview'
import { api } from '../../api'

/** 홈을 떠났다 돌아와도 고스트 대신 앞의 값에서 이어 간다 */
let kept: Record<string, HomeCard> = {}

/** 카드를 보는 동안만 받는다 */
export function useHomeCards(): Record<string, HomeCard> {
  const [cards, setCards] = useState(kept)
  useLayoutEffect(() => api.overview.cards((all) => setCards((kept = all))), [])
  return cards
}
