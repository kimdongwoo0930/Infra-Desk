import { File, PenLine } from 'lucide-react'
import { useEffect } from 'react'
import { features } from '../../api'
import { cx } from '../../components/ui/cx'
import { TailscaleIcon } from '../../components/ui/icons'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import type { AddMethod } from '../../stores/ui'
import { CheckPanel } from './CheckPanel'
import { ManualForm } from './ManualForm'
import { SshConfig } from './SshConfig'
import { Tailscale } from './Tailscale'
import { isDone, setMethod, useAdd } from './store'

const WIDTHS: Record<AddMethod, string> = { manual: 'max-w-190', ssh: 'max-w-225', tailscale: 'max-w-240' }

export function AddServer() {
  const method = useAdd((s) => s.method)
  const checking = useAdd((s) => s.manual.checking)
  const failed = useAdd((s) => s.manual.check?.result === 'failed')
  const batch = useAdd((s) => (s.method === 'manual' ? null : s[s.method].batch))

  const subtitle =
    method === 'manual' && checking
      ? failed
        ? '연결을 확인하지 못했어요'
        : '연결을 확인하고 있어요'
      : batch
        ? `${method === 'ssh' ? 'ssh config' : 'Tailscale'}에서 고른 ${batch.items.length}대를 ${batch.items.every(isDone) ? '확인했어요' : '확인하고 있어요'}`
        : '서버를 어디서 가져올지 골라주세요'

  const off = [!features.sshConfig && 'ssh config', !features.tailscale && 'Tailscale'].filter(Boolean).join('와 ')

  // 입력과 결과 화면이 바뀔 때 스크롤은 위에서부터
  const stage = method === 'manual' ? String(checking) : String(Boolean(batch))
  useEffect(() => {
    document.querySelector('main')?.scrollTo(0, 0)
  }, [method, stage])

  return (
    <div aria-label="서버 추가" className={cx('mx-auto flex w-full flex-col gap-4 px-10 pt-7 pb-12', WIDTHS[method])}>
      <header>
        <h1 className="text-title">서버 추가</h1>
        <p className="text-body text-ink-muted">{subtitle}</p>
      </header>
      {!(method === 'manual' && checking) && (
        <div>
          <SegmentedControl
            label="추가 방법"
            value={method}
            onValueChange={(next) => setMethod(next as AddMethod)}
            options={[
              { value: 'manual', label: '직접 입력', icon: <PenLine /> },
              { value: 'ssh', label: 'ssh config에서 가져오기', icon: <File />, disabled: !features.sshConfig },
              { value: 'tailscale', label: 'Tailscale', icon: <TailscaleIcon />, disabled: !features.tailscale }
            ]}
          />
          {off && <p className="mt-1.5 text-small text-ink-muted">{off}에서 가져오기는 아직 할 수 없어요</p>}
        </div>
      )}
      {method === 'manual' && (checking ? <CheckPanel /> : <ManualForm />)}
      {method === 'ssh' && <SshConfig />}
      {method === 'tailscale' && <Tailscale />}
    </div>
  )
}
