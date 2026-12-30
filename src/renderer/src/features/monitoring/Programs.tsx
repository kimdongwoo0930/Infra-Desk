// 많이 쓰는 프로그램: [CPU] [메모리]로 고르는 표 하나. "지금"의 값이라 그래프의 지난 시각과는 상관없다
import { useEffect, useRef, useState } from 'react'
import type { ProgramRow, ServerSnapshot } from '../../../../shared/models/overview'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Tip } from '../../components/ui/Tip'
import { programFoldRows } from '../../config/lists'
import { gigabytes } from '../../lib/format'
import { ordered, programKey, type ProgramSort } from '../../lib/programOrder'
import { useUi } from '../../stores/ui'
import { Panel } from './cards'

const SORTS: { value: ProgramSort; label: string }[] = [
  { value: 'cpu', label: 'CPU' },
  { value: 'memory', label: '메모리' }
]

const share = (value: number | undefined): string => (value === undefined ? '—' : `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)}%`)
const size = (bytes: number): string => (bytes >= 1024 ** 3 ? `${gigabytes(bytes)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`)

export function Programs({ connected, programs, failed }: { connected: boolean; programs: ServerSnapshot['programs']; failed: boolean }) {
  const sort = useUi((s) => s.programSort)
  const [open, setOpen] = useState(false)
  /** 누르고 있거나 포커스가 줄에 있으면 그때의 차례 */
  const [held, setHeld] = useState<string[] | null>(null)
  const body = useRef<HTMLTableSectionElement>(null)
  const rows = ordered(programs?.rows ?? [], sort, held)
  const hold = (): void => setHeld((now) => now ?? rows.map(programKey))
  const release = (): void => {
    if (!body.current?.contains(document.activeElement)) setHeld(null)
  }
  // 표 밖에서 뗀 것도
  useEffect(() => {
    window.addEventListener('pointerup', release)
    return () => window.removeEventListener('pointerup', release)
  }, [])

  return (
    <Panel
      title="많이 쓰는 프로그램"
      sub={connected && programs ? (failed ? '마지막 값' : '지금') : undefined}
      action={
        <SegmentedControl
          label="차례"
          value={sort}
          onValueChange={(next) => {
            setHeld(null)
            useUi.setState({ programSort: next })
          }}
          options={SORTS}
        />
      }
    >
      {!connected ? (
        <p className="text-body text-ink-secondary">연결되면 보여요</p>
      ) : !programs ? (
        <p className="text-body text-ink-secondary">{failed ? '프로그램을 읽지 못했어요' : '읽는 중이에요'}</p>
      ) : (
        <>
          <table aria-label="많이 쓰는 프로그램" className="w-full table-fixed text-body">
            <thead className="text-small text-ink-muted">
              <tr>
                <th className="pb-1 text-left font-normal">이름</th>
                <th className="w-20 pb-1 text-left font-normal">계정</th>
                <th className="w-14 pb-1 text-right font-normal">CPU</th>
                <th className="w-18 pb-1 text-right font-normal">메모리</th>
              </tr>
            </thead>
            <tbody
              ref={body}
              onPointerDown={hold}
              onFocus={hold}
              onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setHeld(null)}
            >
              {rows.slice(0, open ? undefined : programFoldRows).map((row) => (
                <Row key={programKey(row)} row={row} />
              ))}
            </tbody>
          </table>
          {rows.length > programFoldRows && (
            <Button variant="ghost" size="sm" className="mt-2 -ml-2.5" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? '접기' : '더 보기'}
            </Button>
          )}
          {programs.unseen !== undefined && <p className="mt-2 text-small text-ink-muted">짧게 돌고 끝난 프로그램이 {programs.unseen}%를 썼어요</p>}
          {programs.capped && <p className="mt-2 text-small text-ink-muted">프로그램이 많아서 일부만 봤어요</p>}
          {programs.own && <p className="mt-2 text-small text-ink-muted">내 계정의 프로그램만 보여요</p>}
        </>
      )}
    </Panel>
  )
}

function Row({ row }: { row: ProgramRow }) {
  const name = row.count > 1 ? `${row.name} ×${row.count}` : row.name
  const unit = row.unit && row.unit !== row.name ? row.unit : undefined
  const full = [name, unit, row.user && `계정 ${row.user}`].filter(Boolean).join(' · ')
  return (
    <tr className="border-t border-line">
      <td className="py-1 pr-2">
        <Tip text={full}>
          <span tabIndex={0} className="block truncate rounded-sm">
            {name}
            {unit && <span className="text-ink-muted"> · {unit}</span>}
          </span>
        </Tip>
      </td>
      <td className="truncate py-1 pr-2 text-ink-secondary">{row.user ?? '—'}</td>
      <td className={cx('py-1 text-right tabular-nums', row.cpu === undefined && 'text-ink-muted')}>{share(row.cpu)}</td>
      <td className="py-1 text-right whitespace-nowrap tabular-nums">{size(row.memory)}</td>
    </tr>
  )
}
