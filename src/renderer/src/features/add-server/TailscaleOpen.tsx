// [Tailscale 열기]. 열 앱이 없으면 명령을 복사할 수 있게 하고, 설치되지 않았으면 아무것도 없다
import { Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { TailscaleOpener } from '../../../../shared/models/importFrom'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { TailscaleIcon } from '../../components/ui/icons'
import { notify } from '../../stores/notices'

const COMMAND = 'sudo tailscale up'

async function open(): Promise<void> {
  const result = await api.importFrom.openTailscale().catch(() => null)
  if (!result?.ok) notify({ tone: 'warning', title: 'Tailscale을 열지 못했어요', body: '직접 열어 주세요' })
}

/** takeFocus: 화면이 저절로 바뀌어 포커스를 잃었으면 버튼이 생길 때 그리로 */
export function TailscaleOpen({ size, takeFocus }: { size?: 'sm'; takeFocus?: boolean }) {
  const [opener, setOpener] = useState<TailscaleOpener>('none')
  const box = useRef<HTMLDivElement>(null)
  const wants = useRef(takeFocus)

  useEffect(() => {
    void api.importFrom.tailscaleOpener().then(setOpener, () => setOpener('none'))
  }, [])

  useEffect(() => {
    if (!wants.current || opener === 'none') return
    wants.current = false
    const active = document.activeElement
    // 그사이 다른 곳으로 옮겼으면 그대로 둔다
    if (!active || active === document.body || active === box.current?.closest('[data-grab]')) box.current?.querySelector('button')?.focus()
  }, [opener])

  if (opener === 'none') return null
  if (opener === 'command') {
    return (
      <div ref={box} className="flex flex-none items-center gap-2 rounded-md border border-line bg-bg pl-3">
        <code className="text-code select-text">{COMMAND}</code>
        <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => window.api.copyText(COMMAND)}>
          복사
        </Button>
      </div>
    )
  }
  return (
    <div ref={box} className="contents">
      <Button size={size} icon={size ? undefined : <TailscaleIcon />} onClick={() => void open()}>
        Tailscale 열기
      </Button>
    </div>
  )
}
