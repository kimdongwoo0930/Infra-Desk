// 한 줄 모양이 아닌 항목: 키 목록 표, 버전
import { Ellipsis, RefreshCw } from 'lucide-react'
import type { SshKey } from '../../../../shared/models'
import { Button } from '../../components/ui/Button'
import { IconButton } from '../../components/ui/IconButton'
import { OffReason } from '../../components/ui/OffReason'
import { Table } from '../../components/ui/Table'
import { LogoTile } from '../../layout/Logo'
import { osText } from '../../lib/osText'
import { useData } from '../../stores/data'
import { NOT_YET, text, type Context, type Item } from './items'

const PASSPHRASE: Record<SshKey['passphrase'], string> = {
  none: '없음',
  session: '앱 켜는 동안',
  keychain: osText.savedPassphrase
}

function KeyList({ item, context }: { item: Item; context: Context }) {
  const keys = useData((s) => s.keys)
  const used = (id: string): number =>
    context.servers.filter((s) => s.auth.kind === 'key' && s.auth.keyId === id).length
  return (
    <>
      {keys.length === 0 ? (
        <p className="px-4.5 py-3.5 text-body text-ink-muted">등록한 키가 없어요</p>
      ) : (
        <Table
          plain
          label="키 목록"
          columns={[
            { header: '이름' },
            { header: '종류' },
            { header: '경로' },
            { header: '키 암호' },
            { header: '쓰는 곳' },
            { header: <span className="sr-only">메뉴</span> }
          ]}
          rows={keys.map((key) => ({
            id: key.id,
            cells: [
              <span key="name" title={key.name} className="block max-w-36 truncate">
                {key.name}
              </span>,
              <span key="type" className="whitespace-nowrap text-ink-secondary">{key.type}</span>,
              <code key="path" title={key.path} className="block max-w-52 truncate text-code text-ink-secondary">
                {key.path}
              </code>,
              <span key="pass" className="whitespace-nowrap">{PASSPHRASE[key.passphrase]}</span>,
              <span key="used" className="whitespace-nowrap text-ink-muted">
                {used(key.id) ? `서버 ${used(key.id)}` : '없음'}
              </span>,
              <OffReason key="menu" reason="이름 바꾸기와 목록에서 빼기는 아직 할 수 없어요">
                <IconButton size="sm" label={`${key.name} 키 메뉴`} icon={<Ellipsis />} />
              </OffReason>
            ]
          }))}
        />
      )}
      <p className="border-t border-line px-4.5 py-3 text-small text-ink-muted">{text(item.description, context)}</p>
    </>
  )
}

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
  if (item.control.block === 'keys') return <KeyList item={item} context={context} />
  return <Version item={item} context={context} />
}
