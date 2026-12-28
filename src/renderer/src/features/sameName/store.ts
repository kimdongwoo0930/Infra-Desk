// 같은 이름을 묻는 창 하나. 붙여넣기와 다운로드가 같이 쓴다. 한 번에 하나씩, 나중 것은 기다린다
import { create } from 'zustand'
import type { Do } from '../transfer/answers'

export interface ItemInfo {
  /** '6.1 MB', '폴더', '링크' */
  what: string
  modifiedAt: number
}

export interface Option {
  value: Do
  label: string
  /** 'rename'은 고르지 않았을 때 될 이름을 대신 적는다 */
  hint: string
  off?: boolean
}

export interface Question {
  serverId: string
  title: string
  /** 같은 이름이 있는 곳. 없으면 서버 이름과 주소 */
  place?: string
  /** 같은 이름이 있는 자리 */
  path: string
  /** '붙여넣는 3개 중 2번째' */
  note?: string
  there: ItemInfo & { label: string }
  coming: ItemInfo & { label: string }
  options: Option[]
  initial: Do
  rename: {
    suggested: string
    isFolder: boolean
    /** '받아요', '붙여넣어요' */
    verb: string
    /** 못 쓰면 까닭 */
    check(name: string): Promise<string | null>
  }
  /** 이 답을 고르면 뒤에 더 물을 수 */
  rest(choice: Do): number
  /** 여럿이면 [모두 취소] */
  many: boolean
}

export interface Answer {
  do: Do
  /** do가 'rename'일 때 */
  name: string
  all: boolean
}

export interface Asked extends Question {
  id: number
  /** undefined면 모두 취소 */
  answer(answer: Answer | undefined): void
}

export const useSameName = create<{ asked: Asked | null }>()(() => ({ asked: null }))

let last = 0
let line: Promise<unknown> = Promise.resolve()

/** alive가 거짓이 된 것은 묻지 않고 취소 */
export function askSameName(question: Question, alive: () => boolean = () => true): Promise<Answer | undefined> {
  const next = line.then(
    () =>
      new Promise<Answer | undefined>((resolve) => {
        if (!alive()) return resolve(undefined)
        useSameName.setState({
          asked: {
            ...question,
            id: ++last,
            answer: (answer) => {
              useSameName.setState({ asked: null })
              resolve(answer)
            }
          }
        })
      })
  )
  line = next.catch(() => undefined)
  return next
}
