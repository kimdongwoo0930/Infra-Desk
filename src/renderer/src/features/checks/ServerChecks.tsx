// 개요와 모니터링 탭의 "확인할 것" 카드. 없으면 카드째 없다
import { TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ServerCheck } from '../../../../shared/models/overview'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { cx } from '../../components/ui/cx'
import { Tip } from '../../components/ui/Tip'
import { checkFoldRows } from '../../config/lists'
import { clock } from '../../lib/format'
import { checkKey, checkText, checkTitle, WHY } from './text'

const ROW = 'flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left'

/** checks가 undefined면 아직 읽기 전. onOpen이 있으면 줄을 눌러 연다 */
export function ServerChecks({ checks, onOpen }: { checks: ServerCheck[] | undefined; onOpen?: (check: ServerCheck) => void }) {
  const added = useAdded(checks)
  const [open, setOpen] = useState(false)
  const more = (checks?.length ?? 0) - checkFoldRows
  return (
    <>
      {/* 값이 바뀔 때마다 읽지 않게, 새로 생긴 것의 이름만 담는다 */}
      <p role="status" className="sr-only">
        {added}
      </p>
      {checks && checks.length > 0 && (
        <Card title="확인할 것">
          <ul aria-label="확인할 것" className="-mx-2 -my-1.5">
            {(open ? checks : checks.slice(0, checkFoldRows)).map((check) => (
              <li key={checkKey(check)}>
                <Tip text={WHY[check.kind]}>
                  {onOpen ? (
                    <button type="button" onClick={() => onOpen(check)} className={cx(ROW, 'cursor-pointer hover:bg-surface-hover')}>
                      <Line check={check} />
                    </button>
                  ) : (
                    <div tabIndex={0} className={ROW}>
                      <Line check={check} />
                    </div>
                  )}
                </Tip>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <Button variant="ghost" size="sm" className="mt-2 -ml-2.5" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? '접기' : `${more}개 더 보기`}
            </Button>
          )}
        </Card>
      )}
    </>
  )
}

function Line({ check }: { check: ServerCheck }) {
  const { mount, title, value } = checkText(check)
  return (
    <>
      <TriangleAlert aria-hidden="true" className={cx('mt-0.5 size-3.5 flex-none', check.danger ? 'text-danger' : 'text-warning')} />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 text-body font-bold break-words">
          {mount !== undefined && <code className="text-code break-all">{mount}</code>}
          {title}
        </span>
        {value && <span className="min-w-0 text-small break-keep text-ink-muted">{value}</span>}
      </span>
      {check.since !== undefined && <span className="flex-none text-small text-ink-muted tabular-nums">{clock(check.since)}부터</span>}
    </>
  )
}

/** 처음 읽은 것 뒤에 새로 생긴 것의 글 */
function useAdded(checks: ServerCheck[] | undefined): string {
  const seen = useRef<Set<string>>(undefined)
  const [added, setAdded] = useState('')
  const keys = checks?.map(checkKey).join('\n')
  useEffect(() => {
    if (!checks) return
    const before = seen.current
    seen.current = new Set(checks.map(checkKey))
    if (!before) return
    const fresh = checks.filter((check) => !before.has(checkKey(check)))
    if (fresh.length) setAdded(`확인할 것: ${fresh.map(checkTitle).join(', ')}`)
    else if (!checks.length) setAdded('')
    // 어느 것이 있는지가 바뀔 때만
  }, [keys])
  return added
}
