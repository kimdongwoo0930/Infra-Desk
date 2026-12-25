// ssh config에서 가져오기
import { formatAddress } from '../../lib/address'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { useEffect, type MouseEvent, type ReactNode } from 'react'
import type { DraftAuth, ImportHost, SshConfigList } from '../../../../shared/models'
import { agentLabel } from '../../../../shared/rules/agentName'
import { fail } from '../../../../shared/rules/serverRules'
import { shown } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { Table } from '../../components/ui/Table'
import { batchCheckConcurrency } from '../../config/lists'
import { useData, whenData } from '../../stores/data'
import { closeAddServer } from '../../stores/ui'
import { BatchResult } from './BatchResult'
import { blockedLabel } from './blockedLabel'
import { RowNote } from './RowNote'
import { GroupSelect } from './GroupSelect'
import { importRows, selectionAfter, type ImportRow } from './importRows'
import { useGrab } from './useGrab'
import { groupOf, patchSsh, startBatch, useAdd } from './store'

/** 늦게 온 앞의 답을 버린다 */
let request = 0

async function load(): Promise<void> {
  const mine = ++request
  patchSsh({ loading: true })
  // 부르는 길에서 난 오류도 받는다. 안 받으면 "읽는 중"에 멈춘다
  const result = await api.importFrom.sshConfig().catch(() => fail('unreadable', '~/.ssh/config를 읽지 못했어요'))
  // "이미 추가됨"을 알려면 서버 목록이 있어야 한다
  await whenData((d) => d.loaded)
  if (mine !== request) return
  if (!result.ok) return patchSsh({ loading: false, list: null, error: { code: result.code, message: result.message, command: 'command' in result ? result.command : undefined } })
  const list = result.value
  const { selected, picked } = useAdd.getState().ssh
  patchSsh({
    loading: false,
    error: null,
    list,
    selected: selectionAfter(importRows(list.hosts, useData.getState().servers), picked ? selected : null)
  })
}

/** [다시 읽기]로 화면이 바뀌어 누른 버튼이 사라졌으면 새 화면의 첫 칸이나 제목으로 */
async function reload(): Promise<void> {
  await load()
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return
    document.querySelector<HTMLElement>('main [role=checkbox]:not([disabled]), main [data-grab]')?.focus()
  })
}

function draftAuth(auth: ImportHost['auth']): DraftAuth {
  if (auth.kind === 'key') return { kind: 'key-path', path: auth.path }
  // 공개키를 빠뜨리면 키 하나가 agent의 모든 키가 된다. 그대로 옮긴다
  if (auth.kind === 'agent') return auth
  return { kind: 'password', saved: false }
}

const authText = (auth: ImportHost['auth']): string =>
  auth.kind === 'key' ? (auth.path ? `키 · ${shown(auth.path)}` : '정할 수 없음') : auth.kind === 'agent' ? agentLabel(auth) : '비밀번호'

/** 읽지 못한 이유마다 할 일이 다르다 */
function ReadError({ code, message, command }: { code: string; message: string; command?: string }) {
  const locked = code === 'unsafe' || code === 'denied'
  return (
    <div tabIndex={-1} data-grab className="rounded-lg border border-line bg-surface outline-none">
      <EmptyState
        title={message}
        description={
          code === 'not-found'
            ? '~/.ssh/config 파일을 만들거나 직접 입력으로 추가해 주세요'
            : command
              ? '터미널에서 아래 명령을 실행한 뒤 다시 읽어 주세요'
              : locked
                ? '파일을 읽을 권한이 있는지 봐 주세요'
                : '직접 입력으로도 추가할 수 있어요'
        }
        action={
          <div className="flex flex-col items-center gap-3">
            {command && (
              <div className="flex items-center gap-2 rounded-md border border-line bg-bg py-1 pr-1 pl-3">
                <code className="text-code select-text">{command}</code>
                <Button size="sm" variant="ghost" icon={<Copy />} onClick={() => window.api.copyText(command)}>
                  복사
                </Button>
              </div>
            )}
            <Button icon={<RefreshCw />} onClick={() => void reload()}>
              다시 읽기
            </Button>
          </div>
        }
      />
    </div>
  )
}

/** 빼거나 읽지 않은 것. 없으면 아무것도 없다 */
function Skipped({ skippedMatches, unread, unreadMore, truncated, droppedLines, timedOut }: Omit<SshConfigList, 'hosts'>) {
  if (!skippedMatches.length && !unread.length && !truncated && !droppedLines && !timedOut) return null
  const file = ({ path, message }: SshConfigList['unread'][number]): string => `${path} · ${message}`
  return (
    <div className="flex flex-col gap-1 border-t border-line px-4.5 py-2.5 text-small text-ink-muted">
      {skippedMatches.length > 0 && <p>Match {skippedMatches.join(', ')} 조건은 따지지 않았어요</p>}
      {unread.length === 1 && unreadMore === 0 && <p className="break-all">파일 1개를 읽지 못했어요 · {file(unread[0]!)}</p>}
      {unread.length + unreadMore > 1 && (
        <details>
          <summary className="cursor-pointer">파일 {unread.length + unreadMore}개를 읽지 못했어요</summary>
          <ul className="mt-1 break-all">
            {unread.map((one) => (
              <li key={one.path}>{file(one)}</li>
            ))}
            {unreadMore > 0 && <li>그 밖에 {unreadMore}개</li>}
          </ul>
        </details>
      )}
      {droppedLines > 0 && <p>config의 {droppedLines}줄은 읽지 못해서 뺐어요</p>}
      {truncated && <p>서버가 너무 많아서 뒤의 것은 뺐어요</p>}
      {timedOut && <p>읽는 데 너무 오래 걸려서 뒤는 읽지 못했어요</p>}
    </div>
  )
}

export function SshConfig() {
  const { list, error, loading, selected, batch } = useAdd((s) => s.ssh)
  const servers = useData((s) => s.servers)

  // 탭에 들어올 때와 결과 화면에서 돌아올 때 다시 읽는다
  const inBatch = Boolean(batch)
  useEffect(() => {
    if (!inBatch) void load()
  }, [inBatch])

  useGrab('main [role=checkbox]:not([disabled]), main [data-grab]', Boolean(list || error))

  if (batch) return <BatchResult method="ssh" />
  if (error) return <ReadError {...error} />

  if (!list) {
    return (
      <div aria-busy="true" aria-label="ssh config 읽는 중" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4.5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-7" />
        ))}
      </div>
    )
  }

  const rows = importRows(list.hosts, servers)
  const chosen = rows.filter((row) => row.state === 'addable' && selected?.includes(row.host.alias))
  const importable = rows.some((row) => row.state === 'addable')

  const toggle = (alias: string): void =>
    patchSsh({ picked: true, selected: selected?.includes(alias) ? selected.filter((a) => a !== alias) : [...(selected ?? []), alias] })

  const onRow = (event: MouseEvent, row: ImportRow): void => {
    // 체크 상자는 스스로 바뀐다
    if (row.state === 'addable' && !(event.target as Element).closest('button, label, input')) toggle(row.host.alias)
  }

  const start = (): void => {
    if (!chosen.length) return
    const groupId = groupOf(useAdd.getState().groupIds.ssh)
    startBatch(
      'ssh',
      chosen.map(({ name, host: h }) => ({
        name,
        openKey: h.openKey,
        draft: { name, groupId, host: h.host, port: h.port, user: h.user, auth: draftAuth(h.auth), source: 'ssh-config' }
      }))
    )
  }

  return (
    <>
      <section aria-label="~/.ssh/config" className="overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex items-center gap-3 px-4.5 py-3">
          {/* 고를 것이 없으면 다시 읽은 뒤 포커스가 여기로 */}
          <p tabIndex={-1} data-grab={importable ? undefined : true} className="min-w-0 flex-1 text-body outline-none">
            <code className="text-code">~/.ssh/config</code>에서 {rows.length}대를 찾았어요 · {chosen.length}대 선택
          </p>
          <Button size="sm" icon={<RefreshCw />} aria-disabled={loading} onClick={() => !loading && void reload()}>
            다시 읽기
          </Button>
        </header>
        <div className="border-t border-line">
          <Table
            plain
            label="ssh config의 서버"
            columns={[
              { header: <span className="sr-only">선택</span>, className: 'w-10' },
              { header: '이름 (Host)' },
              { header: '주소' },
              { header: '사용자' },
              { header: '인증' }
            ]}
            rows={rows.map((row, index) => {
              const { host, name, state } = row
              const usable = state === 'addable'
              const cell = (children: ReactNode, className?: string) => (
                <div
                  onClick={(event) => onRow(event, row)}
                  className={cx('-my-2 flex min-h-11 flex-col justify-center py-1', usable && 'cursor-pointer', className)}
                >
                  {children}
                </div>
              )
              const note = state === 'blocked' ? blockedLabel(host.blocked!) : state === 'added' ? { label: '이미 추가됨' } : null
              return {
                // 못 쓰는 이름은 빼고 나면 겹칠 수 있다
                id: `${index} ${host.alias}`,
                disabled: !usable,
                cells: [
                  cell(
                    <Checkbox
                      aria-label={`${host.alias} 선택`}
                      disabled={!usable}
                      checked={usable && Boolean(selected?.includes(host.alias))}
                      onCheckedChange={() => toggle(host.alias)}
                    />
                  ),
                  cell(
                    <>
                      <span title={host.alias} className="max-w-40 truncate font-semibold">
                        {host.alias}
                      </span>
                      {note && <RowNote {...note} />}
                      {usable && name !== host.alias && (
                        <span title={name} className="max-w-44 truncate text-small text-ink-muted">
                          {name}{/[036]$/.test(name) ? '으로' : '로'} 저장해요
                        </span>
                      )}
                    </>
                  ),
                  cell(
                    <code title={formatAddress(host.host, host.port)} className="block max-w-40 truncate text-code">
                      {formatAddress(host.host, host.port)}
                    </code>
                  ),
                  cell(
                    <>
                      <code title={host.user} className="block max-w-24 truncate text-code">
                        {host.user}
                      </code>
                      {usable && host.localUser && <RowNote tone="muted" label="기본값" tip="config에 없어서 이 컴퓨터의 사용자 이름을 써요" />}
                    </>
                  ),
                  cell(
                    <>
                      <span title={authText(host.auth)} className="max-w-48 truncate text-code">
                        {authText(host.auth)}
                      </span>
                      {host.keyMissing && <span className="text-small text-warning">키 파일이 없어요</span>}
                      {host.openKey && <RowNote tone="warning" label="키 권한 확인" tip="키 파일을 다른 사용자도 읽을 수 있어요" />}
                    </>
                  )
                ]
              }
            })}
          />
        </div>
        <Skipped {...list} />
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4.5 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="text-label text-ink-secondary">
              넣을 그룹
            </span>
            <GroupSelect method="ssh" label="넣을 그룹" hideLabel className="w-40" />
          </div>
          <p className="min-w-0 flex-1 basis-60 text-small text-ink-muted">
            {importable ? (
              <>
                <code className="text-code">~/.ssh/config</code>는 읽기만 해요. 가져온 뒤에 파일을 고쳐도 앱의 서버는 바뀌지 않아요.
              </>
            ) : (
              '가져올 수 있는 서버가 없어요. ~/.ssh/config에 서버를 더하고 [다시 읽기]를 눌러주세요.'
            )}
          </p>
        </footer>
      </section>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-small text-ink-muted">{batchCheckConcurrency}대씩 동시에 확인하고, 통과한 서버만 저장해요</p>
        <Button variant="ghost" onClick={closeAddServer}>
          취소
        </Button>
        <Button variant="primary" icon={<Check />} disabled={!chosen.length} onClick={start}>
          선택한 {chosen.length}대 확인 후 추가
        </Button>
      </div>
    </>
  )
}
