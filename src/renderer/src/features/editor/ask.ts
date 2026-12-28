// 저장하다가 사용자에게 고르게 하는 창. 한 번에 하나씩 차례로 띄운다
import { create } from 'zustand'
import type { Diff } from './diff'

export interface Choice {
  id: string
  label: string
  variant?: 'primary' | 'secondary' | 'danger' | 'danger-outline'
}

export interface Question {
  title: string
  body: string
  /** 점을 붙이지 않는 목록(파일 이름) */
  items?: string[]
  /** 다툼 창의 바뀐 곳. null이면 줄바꿈만 다르다 */
  changes?: { diff: Diff | null } | { why: 'not-text' | 'too-big' }
  /** 바뀐 곳 아래의 한 줄 */
  note?: string
  /** 첫 번째는 늘 cancel. Esc와 같고 처음 포커스가 간다 */
  choices: Choice[]
}

export const useAsk = create<{ asking: (Question & { answer: (id: string) => void }) | null }>()(() => ({ asking: null }))

export const CANCEL: Choice = { id: 'cancel', label: '취소' }

let line: Promise<unknown> = Promise.resolve()

export function choose(question: Question): Promise<string> {
  const mine = line.then(
    () =>
      new Promise<string>((resolve) => {
        useAsk.setState({
          asking: {
            ...question,
            answer: (id) => {
              useAsk.setState({ asking: null })
              resolve(id)
            }
          }
        })
      })
  )
  line = mine
  return mine
}
