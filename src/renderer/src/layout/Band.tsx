// 상단 바 아래의 띠. 서버 탓이 아닌 것(내 네트워크, 내 Tailscale)을 한 번만 말한다
import type { ReactNode } from 'react'

export function Band({ icon, title, detail, note, action }: { icon: ReactNode; title: string; detail: string; note?: string; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-none items-center gap-3 border-b border-line bg-warning-soft px-3.5 py-1.5">
      <span aria-hidden="true" className="flex flex-none text-warning [&_svg]:size-3.5">
        {icon}
      </span>
      <p title={detail} className="min-w-0 flex-1 truncate text-body">
        <b>{title}</b> <span className="text-ink-secondary">· {detail}</span>
      </p>
      {note && <span className="flex-none text-small text-ink-secondary">{note}</span>}
      {action}
    </div>
  )
}
