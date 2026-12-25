// [Tailscale 열기]. 열 앱이 없으면 명령을 복사할 수 있게 하고, 설치되지 않았으면 아무것도 없다
import { Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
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

export function TailscaleOpen({ size }: { size?: 'sm' }) {
  const [opener, setOpener] = useState<TailscaleOpener>('none')

  useEffect(() => {
    void api.importFrom.tailscaleOpener().then(setOpener, () => setOpener('none'))
  }, [])

  if (opener === 'none') return null
  if (opener === 'command') {
    return (
      <div className="flex flex-none items-center gap-2 rounded-md border border-line bg-bg pl-3">
        <code className="text-code select-text">{COMMAND}</code>
        <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => window.api.copyText(COMMAND)}>
          복사
        </Button>
      </div>
    )
  }
  return (
    <Button size={size} icon={size ? undefined : <TailscaleIcon />} onClick={() => void open()}>
      Tailscale 열기
    </Button>
  )
}
