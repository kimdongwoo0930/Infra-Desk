// 한 줄 모양이 아닌 항목: 키 목록 표, 버전
import { KeyList } from './KeyList'
import { RefreshCw } from 'lucide-react'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { LogoTile } from '../../layout/Logo'
import { NOT_YET, text, type Context, type Item } from './items'

function Version({ item, context }: { item: Item; context: Context }) {
  return (
    <div className="flex flex-wrap items-center gap-4 p-4.5">
      <LogoTile />
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
        <span className="text-heading">{text(item.name, context)}</span>
        <span className="text-body text-ink-muted">{text(item.description, context)}</span>
      </div>
      <OffReason reason={NOT_YET}>
        <Button icon={<RefreshCw />}>지금 확인</Button>
      </OffReason>
    </div>
  )
}

export function Block({ item, context }: { item: Item; context: Context }) {
  if (item.control.kind !== 'block') return null
  if (item.control.block === 'keys') return <KeyList servers={context.servers} note={text(item.description, context)} />
  return <Version item={item} context={context} />
}
