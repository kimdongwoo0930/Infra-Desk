// 설정 화면의 오른쪽. 설정은 탭이 아니라 왼쪽 목록 자리까지 바꾸는 화면이다
import { Plus } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, features } from '../../api'
import { Button } from '../../components/ui/Button'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { isComposing } from '../../components/ui/ime'
import { dialogOpen } from '../../lib/focus'
import { osText, thisComputer } from '../../lib/osText'
import { refreshUsage, useData, whenData } from '../../stores/data'
import { closeSettings, useUi } from '../../stores/ui'
import { Block } from './blocks'
import { ITEMS, SECTIONS, search, secretCounts, type Context, type Item } from './items'
import { offNote } from './off'
import { KeyDialog } from '../keys/KeyDialog'
import { Row, type ButtonAction } from './Row'
import { SEARCH_ID } from './SettingsSidebar'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'

/** Esc: 메뉴·확인 창 → 숫자 되돌리기(각자 처리) → 찾기 글자 지우기 → 나가기. ⌘F(맥이 아니면 Ctrl+F): 찾기 */
function useSettingsKeys(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposing(event) || dialogOpen()) return
      const [main, other] = window.api.os === 'mac' ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey]
      if (main && !other && !event.altKey && !event.shiftKey && event.code === 'KeyF') {
        event.preventDefault()
        const input = document.getElementById(SEARCH_ID) as HTMLInputElement | null
        input?.focus()
        input?.select()
      } else if (event.key === 'Escape') {
        if (!useUi.getState().settingsQuery) return closeSettings()
        // 결과에 있던 포커스는 결과와 함께 사라지니 찾기 칸으로
        if (document.activeElement?.closest('main')) document.getElementById(SEARCH_ID)?.focus()
        useUi.setState({ settingsQuery: '' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/** 같은 묶음 이름끼리 모은다 */
function grouped(items: Item[], by: (item: Item) => string): [string, Item[]][] {
  const map = new Map<string, Item[]>()
  for (const item of items) map.set(by(item), [...(map.get(by(item)) ?? []), item])
  return [...map]
}

function GroupCard({
  title,
  items,
  context,
  addKey,
  note,
  onAction
}: {
  title: string
  items: Item[]
  context: Context
  /** 이 묶음이 모두 꺼진 까닭 */
  note?: string
  /** 키 목록 묶음의 [키 추가] */
  addKey: boolean
  onAction: (action: ButtonAction) => void
}) {
  const footer = items.find((item) => item.footer)?.footer
  const [adding, setAdding] = useState(false)
  return (
    <section aria-label={title || undefined} className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
      {title && (
        <header className="flex items-center gap-2 px-4.5 pt-3.5 pb-1">
          <h2 className="min-w-0 flex-1 truncate text-body font-bold text-ink-secondary">{title}</h2>
          {addKey && (
            <Button size="sm" data-add-key icon={<Plus />} onClick={() => setAdding(true)}>
              키 추가
            </Button>
          )}
        </header>
      )}
      {note && <p className="px-4.5 pt-1 pb-1 text-small text-ink-muted">{note}</p>}
      <div className="divide-y divide-line">
        {items.map((item) =>
          item.control.kind === 'block' ? (
            <div key={item.id}>
              <Block item={item} context={context} />
            </div>
          ) : (
            <Row key={item.id} item={item} context={context} onAction={onAction} />
          )
        )}
      </div>
      {footer && <p className="border-t border-line px-4.5 py-3 text-small text-ink-muted">{footer}</p>}
      {adding && <KeyDialog onClose={() => setAdding(false)} onAdded={() => setAdding(false)} />}
    </section>
  )
}

export function SettingsBody({ onDone }: { onDone: (message: string) => void }) {
  const settings = useData((s) => s.settings) ?? DEFAULT_SETTINGS
  const servers = useData((s) => s.servers)
  const usage = useData((s) => s.usage)
  const app = useData((s) => s.app)
  const sectionId = useUi((s) => s.settingsSection)
  const query = useUi((s) => s.settingsQuery)
  const [asking, setAsking] = useState<ButtonAction | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const keys = useData((s) => s.keys)
  /** 지우는 중에는 확인 창을 다시 열지 않는다 */
  const clearing = useRef(false)
  useSettingsKeys()
  useEffect(() => void refreshUsage(), [])

  // 분류를 바꾸거나 찾으면 맨 위부터
  useLayoutEffect(() => {
    root.current?.closest('main')?.scrollTo(0, 0)
  }, [sectionId, query])

  const context: Context = { settings, servers, keys, usage, app }
  const searching = query.trim() !== ''
  const section = SECTIONS.find((s) => s.id === sectionId) ?? SECTIONS[0]
  const found = searching ? search(query, context) : []
  // 분류 전체가 꺼졌으면 제목 아래에 한 번만
  const sectionNote = searching ? undefined : offNote(ITEMS.filter((item) => item.section === section.id), features)
  const cards = searching
    ? grouped(found, (item) =>
        [SECTIONS.find((s) => s.id === item.section)!.label, item.group].filter(Boolean).join(' · ')
      )
    : grouped(
        ITEMS.filter((item) => item.section === section.id),
        (item) => item.group
      )

  // 값이 바뀌어 결과가 사라지면서 포커스도 없어지면 찾기 칸으로
  const foundIds = found.map((item) => item.id).join()
  useLayoutEffect(() => {
    if (searching && document.activeElement === document.body) document.getElementById(SEARCH_ID)?.focus()
  }, [foundIds])

  const ask = (action: ButtonAction): void => {
    if (action === 'open-folder') return void api.data.openFolder()
    if (!clearing.current) setAsking(action)
  }

  const clear = async (action: ButtonAction): Promise<void> => {
    setAsking(null)
    if (clearing.current) return
    clearing.current = true
    const secrets = action === 'clear-secrets'
    const result = await (secrets ? api.data.clearSecrets() : api.data.clearMonitoring())
    // 화면의 개수가 바뀌어 버튼이 꺼질 때까지 기다린다
    if (result.ok) {
      // 용량과 개수는 저절로 바뀌지 않는다
      await refreshUsage()
      await whenData((d) =>
        secrets ? !d.usage?.passwordCount && !d.usage?.passphraseCount && !d.usage?.secretCopies : !d.usage?.monitoringBytes
      )
    }
    clearing.current = false
    if (!result.ok) return
    onDone(action === 'clear-secrets' ? '저장한 비밀값을 모두 지웠어요' : '모니터링 기록을 지웠어요')
  }

  return (
    <div ref={root} className="px-10 pt-7 pb-12">
      <div className="mx-auto flex max-w-190 flex-col gap-4">
        {searching ? (
          <h1 className="sr-only">설정 찾기 결과</h1>
        ) : (
          <div className="mb-1 flex flex-col gap-1">
            <h1 className="text-title">{section.label}</h1>
            <p className="text-body text-ink-muted">{section.description}</p>
            {sectionNote && <p className="text-body text-ink-secondary">{sectionNote}</p>}
          </div>
        )}
        {searching && found.length === 0 && (
          <p role="status" className="py-12 text-center text-body break-all text-ink-muted">
            '{query.trim()}'에 맞는 설정이 없어요
          </p>
        )}
        {cards.map(([title, items]) => (
          <GroupCard
            key={`${searching}-${title}`}
            title={title}
            items={items}
            context={context}
            note={sectionNote ? undefined : offNote(items, features)}
            addKey={!searching && items.some((item) => item.id === 'keys')}
            onAction={ask}
          />
        ))}
      </div>

      <ConfirmDialog
        open={asking === 'clear-monitoring'}
        tone="danger"
        title="모니터링 기록을 지울까요?"
        description={`${thisComputer}에 쌓인 모니터링 기록을 모두 지워요. 되돌릴 수 없어요.`}
        items={['서버 목록과 설정은 그대로예요', '지운 뒤에도 기록은 다시 쌓여요']}
        bullets
        cancelLabel="취소"
        confirmLabel="지우기"
        onCancel={() => setAsking(null)}
        onConfirm={() => void clear('clear-monitoring')}
      />
      <ConfirmDialog
        open={asking === 'clear-secrets'}
        tone="danger"
        title="저장한 비밀값을 모두 지울까요?"
        description={osText.clearSecrets}
        items={[
          `${secretCounts(usage, '와 ')}를 지워요`,
          '지금 연결은 유지돼요. 다음에 연결할 때 다시 물어요',
          '서버 목록과 키 파일은 그대로예요'
        ]}
        bullets
        cancelLabel="취소"
        confirmLabel="모두 지우기"
        onCancel={() => setAsking(null)}
        onConfirm={() => void clear('clear-secrets')}
      />
    </div>
  )
}
