import { Search } from 'lucide-react'
import { IconButton } from '../components/ui/IconButton'
import {
  LeftPanelClosedIcon,
  LeftPanelOpenIcon,
  RightPanelClosedIcon,
  RightPanelOpenIcon
} from '../components/ui/icons'
import { useOnline } from '../lib/online'
import { countStatuses, statusText } from '../lib/status'
import { useData } from '../stores/data'
import { Logo } from './Logo'

export interface TopBarProps {
  leftOpen: boolean
  rightOpen: boolean
  /** 설정 화면에는 왼쪽 목록이 없다 */
  leftDisabled: boolean
  /** 고른 서버가 없으면 파일 패널이 없다 */
  rightDisabled: boolean
  onToggleLeft: () => void
  onToggleRight: () => void
}

export function TopBar({ leftOpen, rightOpen, leftDisabled, rightDisabled, onToggleLeft, onToggleRight }: TopBarProps) {
  const servers = useData((s) => s.servers)
  const statuses = useData((s) => s.statuses)
  const online = useOnline()
  const found = countStatuses(servers, statuses, online)
  // 상태를 아직 읽지 않으면 대수만
  const counts =
    found.length === 1 && found[0]!.kind === 'unknown'
      ? [`서버 ${found[0]!.count}대`]
      : found.map((c) => `${statusText[c.kind]} ${c.count}`)

  return (
    <header className="flex h-header-height flex-none items-center gap-2 border-b border-line bg-surface [-webkit-app-region:drag]">
      {/* 양옆이 같은 폭을 가져야 찾기 칸이 창 가운데에 온다 */}
      <div className="min-w-max flex-1 basis-0">
        {/* 왼쪽 여백은 맥 창 버튼 자리 */}
        <div className="flex items-center gap-2 pl-24">
          <Logo />
          <span className="text-heading">InfraDesk</span>
          <IconButton
            size="sm"
            className="[-webkit-app-region:no-drag]"
            label={leftOpen ? '서버 목록 접기' : '서버 목록 펴기'}
            aria-pressed={leftOpen}
            disabled={leftDisabled}
            onClick={onToggleLeft}
            icon={leftOpen ? <LeftPanelOpenIcon /> : <LeftPanelClosedIcon />}
          />
        </div>
      </div>

      {/* 자리가 모자라면 줄어들고, 더 모자라면 아이콘만 남는다 */}
      <label className="@container flex h-control-sm w-115 min-w-9 items-center gap-2 rounded-md border border-line bg-surface-input px-2.5 text-ink-muted opacity-45 [-webkit-app-region:no-drag]">
        <Search className="size-3.5 flex-none" />
        <input
          type="text"
          disabled
          aria-label="빠른 찾기"
          placeholder="서버, 파일, 명령어 찾기"
          className="min-w-0 flex-1 bg-transparent text-body placeholder:text-ink-muted @max-[9rem]:hidden"
        />
        <kbd className="flex-none rounded-sm border border-line px-1.5 text-caption @max-[9rem]:hidden">⌘K</kbd>
      </label>

      <div className="min-w-11 flex-1 basis-0">
        <div className="flex items-center justify-end gap-3 pr-4">
          {/* 자리가 모자라면 뒤의 개수부터 통째로 숨긴다 */}
          <p title={counts.join(' · ')} className="flex h-5 min-w-0 flex-wrap justify-end overflow-hidden text-body text-ink-secondary">
            {/* 첫 개수도 잘리지 않고 다음 줄로 넘어가게 하는 빈 칸 */}
            <span aria-hidden="true" className="h-5 w-0" />
            {counts.map((text, i) => (
              <span key={text} className="whitespace-nowrap">
                {i > 0 && <span className="px-1.5">·</span>}
                {text}
              </span>
            ))}
          </p>
          <IconButton
            size="sm"
            className="[-webkit-app-region:no-drag]"
            label={rightOpen ? '파일 패널 접기' : '파일 패널 펴기'}
            aria-pressed={rightOpen}
            disabled={rightDisabled}
            onClick={onToggleRight}
            icon={rightOpen ? <RightPanelOpenIcon /> : <RightPanelClosedIcon />}
          />
        </div>
      </div>
    </header>
  )
}
