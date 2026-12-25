// 설정의 키 목록. 줄 끝의 [⋯]로 이름을 바꾸거나 목록에서 뺀다. 키 파일은 건드리지 않는다
import { Ellipsis, PenLine, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '../../api'
import { IconButton } from '../../components/ui/IconButton'
import { Menu } from '../../components/ui/Menu'
import { Table } from '../../components/ui/Table'
import { osText } from '../../lib/osText'
import { GroupNameInput } from '../../layout/GroupNameInput'
import { useData, whenData } from '../../stores/data'
import { notify, shortName } from '../../stores/notices'
import type { Server, SshKey } from '../../../../shared/models'
import { usedText } from './keyUse'

const PASSPHRASE = {
  none: '없음',
  session: '앱 켜는 동안',
  keychain: osText.savedPassphrase
}

const menuButton = (id: string): HTMLElement | null => document.querySelector(`[data-key-menu="${CSS.escape(id)}"]`)

async function remove(key: SshKey, keys: SshKey[]): Promise<void> {
  const result = await api.keys.remove(key.id)
  if (!result.ok) {
    const body = 'servers' in result ? usedText(result.servers) : result.message
    return notify({ tag: `key:${key.id}`, tone: 'error', title: `${shortName(key.name)} 키를 빼지 못했어요`, body })
  }
  await whenData((d) => !d.keys.some((k) => k.id === key.id))
  // 누르던 줄이 사라진다. 다음 줄, 없으면 앞 줄, 그것도 없으면 [키 추가]로
  const at = keys.findIndex((k) => k.id === key.id)
  const next = keys[at + 1] ?? keys[at - 1]
  requestAnimationFrame(() => (next ? menuButton(next.id) : document.querySelector<HTMLElement>('[data-add-key]'))?.focus())
  notify({ tag: `key:${key.id}`, tone: 'success', title: `${shortName(key.name)} 키를 목록에서 뺐어요`, body: '키 파일은 그대로 있어요' })
}

export function KeyList({ servers, note }: { servers: Server[]; note: string }) {
  const keys = useData((s) => s.keys)
  const [renaming, setRenaming] = useState<string | null>(null)
  const users = (id: string): string[] => servers.filter((s) => s.auth.kind === 'key' && s.auth.keyId === id).map((s) => s.name)

  const rename = async (id: string, name: string): Promise<string | null> => {
    const result = await api.keys.rename(id, name)
    if (!result.ok) return result.message
    await whenData((d) => d.keys.some((k) => k.id === id && k.name === result.value.name))
    return null
  }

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
          rows={keys.map((key) => {
            const names = users(key.id)
            return {
              id: key.id,
              cells: [
                renaming === key.id ? (
                  <div key="name" className="w-36">
                    <GroupNameInput
                      label={`${key.name} 키의 새 이름`}
                      emptyMessage="키 이름을 넣어주세요"
                      initial={key.name}
                      onSubmit={(name) => rename(key.id, name)}
                      onClose={(restore) => {
                        setRenaming(null)
                        if (restore) requestAnimationFrame(() => menuButton(key.id)?.focus())
                      }}
                    />
                  </div>
                ) : (
                  <span key="name" title={key.name} className="block max-w-36 truncate">
                    {key.name}
                  </span>
                ),
                <span key="type" className="whitespace-nowrap text-ink-secondary">{key.type}</span>,
                <code key="path" title={key.path} className="block max-w-52 truncate text-code text-ink-secondary">
                  {key.path}
                </code>,
                <span key="pass" className="whitespace-nowrap">{PASSPHRASE[key.passphrase]}</span>,
                <span key="used" title={names.join(', ') || undefined} className="whitespace-nowrap text-ink-muted">
                  {names.length ? `서버 ${names.length}` : '없음'}
                </span>,
                <Menu
                  key="menu"
                  align="end"
                  trigger={<IconButton size="sm" data-key-menu={key.id} label={`${key.name} 키 메뉴`} icon={<Ellipsis />} />}
                  entries={[
                    { type: 'item', label: '이름 바꾸기', icon: <PenLine />, onSelect: () => setRenaming(key.id) },
                    {
                      type: 'item',
                      label: '목록에서 빼기',
                      icon: <Trash2 />,
                      tip: names.length ? usedText(names) : undefined,
                      onSelect: () => void remove(key, keys)
                    }
                  ]}
                />
              ]
            }
          })}
        />
      )}
      <p className="border-t border-line px-4.5 py-3 text-small text-ink-muted">{note}</p>
    </>
  )
}
