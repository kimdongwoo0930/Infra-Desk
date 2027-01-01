// 명령 한 줄. 빈칸과 / 뒤에서 나눈다. 조각 하나가 한 줄보다 길 때만 중간에서(-에서 먼저 끊기지 않게)
import { Fragment } from 'react'

export function Command({ text }: { text: string }) {
  return (
    <>
      {'$ '}
      {text.split(' ').map((word, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          {word.split(/(?<=\/)/).map((piece, at) => (
            <span key={at} className="inline-block max-w-full break-all">
              {piece}
            </span>
          ))}
        </Fragment>
      ))}
    </>
  )
}
