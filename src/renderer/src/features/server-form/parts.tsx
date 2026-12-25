// 서버를 적는 칸들이 같이 쓰는 상자와 "바뀜" 한 줄
import type { ReactNode } from 'react'

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5">
      <h2 className="text-heading">{title}</h2>
      {children}
    </section>
  )
}

/** 편집에서 바뀐 칸 아래의 한 줄. from이 없으면(비밀번호) 원래 값을 말하지 않는다 */
export function ChangedNote({ changed, from }: { changed: boolean | undefined; from?: string }) {
  if (!changed) return null
  const text = from === undefined ? '바뀜' : `바뀜 · 원래 ${from}`
  return (
    <p title={text} className="mt-1 truncate text-small text-accent-ink">
      {text}
    </p>
  )
}
